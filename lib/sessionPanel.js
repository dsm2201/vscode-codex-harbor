"use strict";
const {SessionWatch}=require("./sessionWatch");
const {present,colors,SessionAlerts,aligned}=require("./sessionView");
const clean=s=>String(s).replaceAll("$(","（");
const configKey="codexHandoff";
const view=h=>present(h.sample);

function monitor(vscode,button,{changed,column,select,report,liveSession}){
    const {window,workspace}=vscode;
    const config=()=>workspace.getConfiguration(configKey);
    const alerts=()=>config().get("sessionAlerts",true);
    const color=tone=>new vscode.ThemeColor(colors[tone]);
    let rows=[],catalog,panel,dirty=false,closed=false,check=0;

    function display(){
        dirty=false;
        const states=rows.map(view);
        const n=states.filter(v=>v.tone==="good").length;
        const tone=["bad","warn","muted","good"].find(t=>states.some(v=>v.tone===t))||"muted";
        button.text="$(pulse) "+(states.length?n+"/"+states.length+" ПК":"ПК");
        button.color=color(tone);
        button.tooltip=["Доступные рабочие столы Windows",...rows.map((h,i)=>h.name+" · "+states[i].summary),
            "Нажми для подробностей и повторной проверки"].join("\n");
        if(!panel)return;
        const active=panel.activeItems[0]?.key;
        const items=rows.map((h,i)=>{
            const s=states[i],col=column(h);
            return {key:"host-"+h.id,host:h,iconPath:new vscode.ThemeIcon(s.icon,color(s.tone)),
                label:clean(h.name)+" · "+s.label,description:s.meta,
                detail:(col>=0?"Колонка "+(col+1)+" · ":"")+s.detail};
        });
        items.push({key:"refresh",label:"$(refresh) Проверить сейчас",description:"Только состояние Windows"},
            {key:"alerts",label:alerts()?"$(bell) Уведомления включены":"$(bell-slash) Уведомления выключены",
                description:"Нажми, чтобы переключить"});
        panel.title="Handoff Desk · Рабочие столы Windows · "+n+" из "+states.length+" доступны";
        panel.items=items;
        const item=items.find(v=>v.key===active);
        if(item)panel.activeItems=[item];
    }
    function stop(){
        for(const h of rows)h.watch.dispose();
        rows=[];catalog=null;display();
    }
    function tick(force=false){
        if(!catalog||closed)return;
        const now=Date.now();
        if(force||now>=check||now<check-5000){
            try{
                if(!workspace.isTrusted)throw Error();
                catalog.assertCurrent();
                check=now+5000;
            }catch{
                catalog=null;
                for(const h of rows){
                    h.watch.dispose();
                    h.watch.set({code:"changed",last:h.watch.current.last});
                }
                display();
                return;
            }
        }
        const enabled=alerts();
        for(const h of rows){
            h.watch.tick(force);
            const event=h.alerts.observe(h.sample,enabled&&column(h)>=0,now);
            if(!event)continue;
            const name=clean(h.name);
            if(event==="restored"){
                window.setStatusBarMessage("$(check) "+name+" · Рабочий стол снова доступен",5000);
            }else{
                const s=view(h);
                void window.showWarningMessage(name+" · "+s.label+". "+s.detail,"Состояние ПК").then(action=>{
                    if(action&&!closed&&workspace.isTrusted)show();
                });
            }
        }
        if(dirty)display();
    }
    function start(source,hosts){
        catalog=source;
        rows=hosts;
        for(const h of rows){
            h.alerts=new SessionAlerts();
            h.watch=new SessionWatch(h.spec,sample=>{
                if(closed||!rows.includes(h))return;
                h.sample=aligned(sample,sample.code==="ready"&&!h.local?liveSession?.(h):null);
                dirty=true;
                changed(h,view(h));
            });
            h.sample=h.watch.current;
        }
        display();
        tick(true);
    }
    function show(){
        if(panel){panel.show();return;}
        const q=panel=window.createQuickPick();
        q.placeholder="Выбери ПК, чтобы перейти к чату";
        q.matchOnDescription=true;
        q.onDidHide(()=>{if(panel===q)panel=null;q.dispose();});
        q.onDidAccept(async()=>{
            const entry=q.selectedItems[0]||q.activeItems[0];
            if(!entry||!workspace.isTrusted||panel!==q)return;
            try{
                if(entry.key==="refresh"){tick(true);return;}
                if(entry.key==="alerts"){
                    await config().update("sessionAlerts",!alerts(),vscode.ConfigurationTarget.Global);
                    if(!closed)display();
                    return;
                }
                if(!rows.includes(entry.host))return;
                q.hide();
                await select(entry.host);
            }catch(e){report(e);}
        });
        display();q.show();
    }
    const timer=setInterval(()=>tick(),1000);
    timer.unref?.();
    const focus=window.onDidChangeWindowState(s=>{if(s.focused)tick(true);});
    return {start,stop,show,view,color,dispose(){
        closed=true;clearInterval(timer);focus.dispose();
        const q=panel;panel=null;q?.dispose();
        for(const h of rows)h.watch.dispose();
        rows=[];catalog=null;
    }};
}
module.exports={monitor};
