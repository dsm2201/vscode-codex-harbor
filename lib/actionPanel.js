"use strict";
const {readActions,labels}=require("./deskActions");
const {tabId}=require("./deskLayout");
const clean=s=>String(s||"").replaceAll("$(","（");

function collect(items,tabs,hosts){
    const waiting=new Map();
    for(const a of items){
        const tab=tabs.find(t=>tabId(t)===a.thread);
        if(!tab)continue;
        const host=hosts.find(h=>h.id===a.host);
        if(!host||hosts.some(h=>h.id!==a.host&&h.data.some(t=>t.id===a.thread)))continue;
        const key=a.host+"/"+a.thread;
        if(!waiting.has(key))waiting.set(key,{thread:a.thread,host:a.host,name:clean(host.name),title:clean(tab.label),actions:[]});
        const list=waiting.get(key).actions;
        if(!list.some(x=>x.id===a.id))list.push(a);
    }
    return [...waiting.values()].map(row=>({...row,detail:[...new Set(row.actions.map(a=>labels.get(a.kind)))].join(" · ")}));
}
function actionPanel(vscode,button,{state,open,refresh,report}){
    const {window,workspace}=vscode;
    let disposed=false,signature="",waiting=[];
    const key=r=>r.host+"/"+r.thread;
    const current=()=>{
        if(disposed||!workspace.isTrusted)return [];
        const {dir,tabs,hosts}=state();
        return dir?collect(readActions(dir),tabs,hosts):[];
    };
    async function jump(row){
        if(!row||disposed)return;
        if(current().some(r=>key(r)===key(row)))await open(row.thread);
        else window.setStatusBarMessage("Codex Harbor · Запрос уже закрыт",3200);
    }
    async function choose(){
        const rows=current();
        if(!rows.length){window.setStatusBarMessage("Codex Harbor · Нет запросов, требующих ответа",3200);return;}
        if(rows.length===1)return jump(rows[0]);
        const picked=await window.showQuickPick(rows.map(r=>({label:"$(bell) "+r.name,description:r.title,detail:r.detail,r})),
            {title:"Codex Harbor · Ждут ответа",placeHolder:"Перейти к чату",matchOnDescription:true,matchOnDetail:true});
        return jump(picked?.r);
    }
    async function notify(rows){
        const first=rows[0],only=rows.length===1;
        if(window.state?.focused===false)require("./deskPlus").systemAlert(vscode,"answer",only?first.name:"Desk");
        const message=only?first.name+" · "+first.detail:"Ждут ответа · "+rows.map(r=>r.name).join(", ");
        const selection=await window.showInformationMessage(message,only?"К чату":"Выбрать чат");
        if(selection&&!disposed)await (only?jump(first):choose());
    }
    function check(){
        const next=current(),stamp=JSON.stringify(next);
        if(signature===stamp)return;
        // A status flag may precede the matching prompt by one poll.
        const sameRequest=(a,b)=>a.id===b.id||a.id.includes("-status:")||b.id.includes("-status:");
        const added=next.filter(r=>!waiting.some(v=>key(v)===key(r)&&v.actions.some(a=>r.actions.some(b=>sameRequest(a,b)))));
        waiting=next;
        signature=stamp;
        if(next.length){
            button.text="$(bell) "+(next.length===1?"Нужен ответ · "+next[0].name:"Ждут ответа · "+next.length);
            button.tooltip=next.map(r=>r.name+" · "+r.title+"\n"+r.detail).join("\n\n")+"\n\nНажми для перехода к чату";
            button.backgroundColor=new vscode.ThemeColor("statusBarItem.warningBackground");
            button.show();
        }else button.hide();
        refresh();
        if(added.length&&workspace.getConfiguration("codexHandoff").get("actionAlerts",true))
            void notify(added).catch(report);
    }
    button.hide();
    const timer=setInterval(check,800);
    timer.unref?.();
    return {choose,forChat:thread=>waiting.find(r=>r.thread===thread),dispose(){disposed=true;clearInterval(timer);}};
}
module.exports={actionPanel,collect};
