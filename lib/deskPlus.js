"use strict";
const {readActivity,repair,describe,icons,labels,allowed,grants,grant}=require("./deskActivity");
const {tabId}=require("./deskLayout");
const {showScreen,rdp}=require("./screen");
const {mobilePanel}=require("./mobile");
const {spawn}=require("node:child_process"),path=require("node:path");
const clean=v=>String(v||"").replaceAll("$(","（");

function systemAlert(vscode,kind,label){
    if(vscode.window.state.focused||!vscode.workspace.getConfiguration("codexHandoff").get("windowsAlerts",true))return;
    if(!["answer","done","failed","offline"].includes(kind))return;
    const exe=path.resolve(__dirname,"../assets/HandoffView.exe");
    const child=spawn(exe,["--notice",kind,String(label).replace(/[^\p{L}\d _.-]/gu,"").slice(0,42)||"Desk"],{stdio:"ignore",windowsHide:true});
    child.once("error",()=>{});child.unref();
}
const transferLabels={moving:"Переношу контекст",waiting:"Жду завершения работы или очереди",ready:"Продолжение готово",linked:"Есть ранее созданное продолжение",failed:"Перенос не выполнен",storage:"Не удалось сохранить заметки",uncertain:"Проверь результат переноса",unavailable:"Перенос недоступен в этом сеансе",saved:"Заметки сохранены"};
function contextMeter(row,threshold){
    const n=row?.contextPercent;
    const known=Number.isInteger(n)&&n>=0;
    const filled=known?Math.min(5,Math.round(n/20)):0;
    const stats=row?.compaction;
    const label=(known?"Контекст · занято "+n+"% "+(row.historical?"по последнему сохранённому замеру":"по последнему замеру Codex"):"Контекст · пока нет замера Codex")+
        (stats?" · сжатий "+stats.count:"");
    const policy=!threshold?"Автоперенос отключён":row?.legacy?"Автоперенос приостановлен. На ПК чата работает прежняя служба чатов.\nПосле завершения задач закройте VS Code на всех ПК на две минуты и снова откройте Codex Harbor.":
        threshold===100?"Перенос только при исчерпании контекста":
        "Перенос после ответа, если два сжатия подряд оставили занятыми "+threshold+"% или больше, либо при исчерпании контекста";
    const fmt=v=>Number.isFinite(v)?v.toLocaleString("ru-RU",{maximumFractionDigits:1})+"%":"—";
    const history=stats?.history?.map((r,i)=>"Сжатие №"+(stats.count-i)+"   "+fmt(r.before)+" → "+fmt(r.after)).join("\n");
    const note=stats?.exhausted?"Codex сообщил об исчерпании контекста":stats?.count===0?"Завершённых сжатий пока не зафиксировано.":
        stats?.streak===1?"После одного сжатия занято много места. Жду следующего сжатия.":null;
    return {
        text:"▰".repeat(filled)+"▱".repeat(5-filled)+" "+(known?n+"%":"—")+(stats?" $(fold)"+stats.count:""),
        label,tooltip:[label,history,note,policy,transferLabels[row?.transfer]].filter(Boolean).join("\n"),
        warning:!!(threshold&&(stats?.exhausted||stats?.streak===2))
    };
}
function deskPlus(vscode,context,{state,button,bind,refresh,report,sessions,follow,threshold=80,tasks}){
    const notified=new Set();
    const tried=new Map(),retry=new Map();
    const {window}=vscode;
    const meter=button("contextButton",12.985,"","Заполнение контекста активного чата","activity");
    const warning=new vscode.ThemeColor("statusBarItem.warningBackground");
    const phone=button("phoneButton",12.96,"$(device-mobile)","Подключить телефон через Tailscale","mobile");
    const active=button("activityButton",12.94,"$(pulse) Задачи","Состояние и действия текущего чата","activity");
    let items=new Map(),disposed=false;
    const editor=id=>{
        const {catalog,rows}=state();
        return require("./panelRoutes").editorChat(catalog?.dir,rows,id,items.get(id));
    };
    const current=(uri)=>{
        const id=tabId({input:{uri}})||tabId(window.tabGroups.activeTabGroup.activeTab);
        const {catalog,rows}=state();
        const t=editor(id),h=rows.find(row=>row.id===t?.host);
        if(!catalog||!h)throw Error("Открой чат через список Harbor и выбери его вкладку.");
        catalog.assertCurrent();
        return {catalog,h,t};
    };
    const get=t=>items.get(t?.id)?.host===t?.host?items.get(t?.id):null;
    function tick(){
        if(disposed||!vscode.workspace.isTrusted)return;
        const {catalog,rows}=state();
        const next=readActivity(catalog?.dir);
        let changed=items.size!==next.size;
        for(const [id,r] of next){
            const h=rows.find(x=>x.id===r.host);
            const prev=items.get(id);
            const request=r.move;
            if(request?.turn&&request.turn===r.turn&&Math.abs(Date.now()-request.at)<3600000&&
                !notified.has(id+"/"+r.turn)&&h&&tasks){
                if(request.completed&&!tasks.busy()&&editor(id)?.host===r.host){
                    notified.add(id+"/"+r.turn);
                    void tasks.afterReply({id,source:r.host,target:request.target,head:r.turn,dir:catalog.dir}).catch(report);
                }else if(prev?.move?.turn!==r.turn){
                    window.setStatusBarMessage("Harbor · Проверю перенос чата после завершения ответа",6000);
                }
            }
            if(r.transferAt!==prev?.transferAt||r.legacy!==prev?.legacy||r.historical!==prev?.historical||JSON.stringify(r.compaction)!==JSON.stringify(prev?.compaction))changed=true;
            if(r.transfer==="ready"&&r.next&&tried.get(id)!==r.transferAt&&h&&!(retry.get(id)?.after>Date.now())){
                tried.set(id,r.transferAt);
                void follow(r).then(done=>{
                    if(done===false&&tried.get(id)===r.transferAt&&Date.now()-r.transferAt<90000){
                        const delay=Math.min(20000,(retry.get(id)?.delay||1000)*2);
                        retry.set(id,{after:Date.now()+delay,delay});
                        tried.delete(id);
                    }else retry.delete(id);
                }).catch(report);
            }
            if(r.transfer!==prev?.transfer&&["uncertain","storage","failed"].includes(r.transfer))
                window.setStatusBarMessage("Codex Harbor · "+(h?.name||"")+" · "+transferLabels[r.transfer]+" · Подробности в меню задач",9000);
            if(!prev||prev.host!==r.host||r.last!==prev.last||r.state!==prev.state||prev.contextPercent!==r.contextPercent||
                r.state==="working"||r.state==="tools")changed=true;
            if(!prev||prev.host!==r.host||r.state===prev.state||!h)continue;
            if(["done","failed","offline"].includes(r.state)){
                systemAlert(vscode,r.state,h.name);
                if(r.state==="failed")window.setStatusBarMessage("Codex Harbor · "+h.name+" · Проверь ошибку в чате",6000);
            }
        }
        for(const key of retry.keys())if(!next.has(key))retry.delete(key);
        for(const key of tried.keys())if(!next.has(key))tried.delete(key);
        items=next;
        if(changed)refresh();
    }
    const timer=setInterval(tick,2000);timer.unref();
    context.subscriptions.push({dispose(){disposed=true;clearInterval(timer);}});
    const showPhone=mobilePanel(vscode,context,phone,(starting=false)=>{
        const {catalog,rows}=state();
        if(starting){
            if(!catalog)throw Error("Сначала подключи компьютеры через «Чаты».");
            catalog.assertCurrent();
            return;
        }
        return Object.fromEntries(rows.map(h=>[h.id,sessions.view(h).summary]));
    },()=>{
        const t=editor(tabId(window.tabGroups.activeTabGroup.activeTab));
        if(t?.id&&t.host)return {host:t.host,id:t.id};
    });
    bind("mobile",showPhone);
    function openScreen({h,catalog}){
        if(h.local)throw Error("Выбери колонку удалённого компьютера.");
        return showScreen(vscode,context,h,()=>rdp(catalog.dir,h));
    }
    bind("screen",uri=>openScreen(current(uri)));
    bind("rdp",uri=>{const {h,catalog}=current(uri);return rdp(catalog.dir,h);});
    async function rules({catalog,h,t}){
        if(!t.cwd){
            const {thread}=await catalog.read(h.spec,call=>call("thread/read",{threadId:t.id,includeTurns:false}));
            if(thread?.id!==t.id||!thread.cwd||editor(t.id)?.host!==h.id)throw Error("Проверьте папку чата.");
            t={...t,cwd:thread.cwd};
        }
        const enabled=grants(catalog.dir,h.id,t.cwd);
        const choice=await window.showQuickPick(allowed.map(label=>({label,picked:enabled.includes(label),
            description:label.startsWith("npm")?"Запускает код из проекта":"Git"})),
            {title:h.name+" · "+t.cwd,placeHolder:"Разрешить точные команды на час. Сними все галочки для отключения.",canPickMany:true});
        if(!choice)return;
        const list=choice.map(c=>c.label);
        if(list.length){
            const ok=await window.showWarningMessage("Подтверждать эти команды автоматически в течение часа?",{modal:true,
                detail:h.name+" · "+t.cwd+"\n"+list.join("\n")+"\nДля новых задач в этом окне. Git и npm могут выполнять код проекта, который меняется. Разрешай только в доверенных проектах."},"Разрешить на час");
            if(!ok)return;
        }
        catalog.assertCurrent();
        grant(catalog.dir,h.id,t.cwd,list);
        window.setStatusBarMessage("Codex Harbor · "+(list.length?"Разрешено на час · "+list.length:"Автоподтверждения отключены"),5000);
    }
    bind("rules",uri=>rules(current(uri)));
    async function draft({t,h}){
        const key="handoff.draft."+h.id+"."+t.id;
        const input=window.createInputBox();
        input.title=h.name+" · Черновик для "+clean(t.title);
        input.placeholder="Enter — скопировать для вставки в чат. Esc — сохранить. Очисти для удаления.";
        input.value=await context.secrets.get(key)||"";
        let chain=Promise.resolve();
        const save=value=>{
            chain=chain.then(()=>value?context.secrets.store(key,value):context.secrets.delete(key)).catch(report);
        };
        input.onDidChangeValue(save);
        input.onDidAccept(async()=>{
            const val=input.value;
            if(val)await vscode.env.clipboard.writeText(val);
            input.hide();
            if(val)window.setStatusBarMessage("Скопировано · Ctrl+V в поле чата "+h.name,4500);
        });
        input.onDidHide(()=>input.dispose());input.show();
    }
    bind("draft",uri=>draft(current(uri)));
    bind("activity",async uri=>{
        const target=current(uri),{h,t,catalog}=target,row=get(t);
        const options=[
            {label:"$(pulse) "+describe(row),detail:sessions.view(h).summary,action:"log"},
            {label:row?.next?"$(arrow-right) Открыть продолжение":"$(arrow-right) Перенести контекст сейчас",detail:transferLabels[row?.transfer]||"В этой колонке после завершения ответа",action:"continue"},
            ...(!h.local?[{label:"$(device-desktop) Смотреть экран",action:"screen"},{label:"$(remote) Открыть RDP",action:"rdp"}]:[]),
            {label:"$(shield) Автоподтверждения",description:t.cwd?"Разрешено · "+grants(catalog.dir,h.id,t.cwd).length:"Проверить папку",action:"rules"},
            {label:"$(multiple-windows) Три окна · VS Code и два RDP",action:"windows"},
            {label:"$(repo) Проекты и восстановление",action:"projects"},
            {label:"$(edit) Сохранённый черновик",action:"draft"},
            {label:"$(bell) Ожидают ответа",action:"attention"},
            {label:"$(device-mobile) Телефон",action:"mobile"},
            {label:"$(refresh) Проверить подключение к этому чату",description:"Без повторной отправки",action:"repair"}
        ];
        const chosen=await window.showQuickPick(options,{title:h.name+" · "+clean(t.title),placeHolder:t.cwd});
        if(!chosen||disposed||!vscode.workspace.isTrusted)return;
        catalog.assertCurrent();
        if(chosen.action==="log"){
            if(!row)return window.showInformationMessage("Codex Harbor · Статус появится после подключения чата к новой версии.");
            return window.showQuickPick(row.log.slice().reverse().map(([at,kind])=>({label:labels[kind]||"Подтверждено правилом",description:new Date(at).toLocaleTimeString("ru-RU")})),{title:h.name+" · Последние события"});
        }
        if(chosen.action==="continue"){
            if(!row)throw Error("Открой чат в обновлённом окне Harbor.");
            if(row.next)return follow(row,true);
            if(!["ready","done","failed","interrupted"].includes(row.state))throw Error("Дождись завершения текущего ответа.");
            repair(row,"continue");window.setStatusBarMessage("Codex Harbor · Проверяю контекст",4000);return;
        }
        if(["windows","projects"].includes(chosen.action))return vscode.commands.executeCommand("codexHandoff."+chosen.action);
        if(chosen.action==="repair"){
            if(!row)throw Error("Нет связи с процессом чатов Harbor. После завершения старых задач перезагрузи окно.");
            repair(row);window.setStatusBarMessage("Codex Harbor · Проверяю чат на "+h.name,4000);return;
        }
        if(chosen.action==="screen")return openScreen(target);
        if(chosen.action==="rdp")return rdp(catalog.dir,h);
        if(chosen.action==="draft")return draft(target);
        if(chosen.action==="rules")return rules(target);
        return vscode.commands.executeCommand("codexHandoff."+chosen.action);
    });
    return {
        editor,
        restoreMobile:showPhone.restore,
        label(t){const r=get(t);return r?.transfer==="moving"?"$(sync~spin) Перенос ":r?"$("+icons[r.state]+") ":"";},
        detail(t){return describe(get(t));},
        connected(t){return get(t)?.state==="ready";},
        show(t,id){
            const r=get(t);
            if(id){
                // A native conversation can start before it appears in the picker.
                const view=contextMeter(t?r:items.get(id),threshold);
                meter.text=view.text;
                meter.tooltip=view.tooltip+(t?"\nНажми для действий с чатом":"");
                meter.command=t?"codexHandoff.activity":undefined;
                meter.accessibilityInformation={label:view.label};
                meter.backgroundColor=view.warning?warning:undefined;
                meter.show();
            }else meter.hide();
            active.text=r?"$("+icons[r.state]+") "+labels[r.state]:"$(pulse) Задачи";
            if(r?.transfer==="moving")active.text="$(sync~spin) Переношу контекст";
            active.tooltip=describe(r)+"\n"+(transferLabels[r?.transfer]||"")+"\nЭкран, RDP, правила и журнал этого чата";
            if(t)active.show();else active.hide();
        }
    };
}
module.exports={deskPlus,systemAlert,contextMeter};
