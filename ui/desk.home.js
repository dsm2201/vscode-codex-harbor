"use strict";
const api=acquireVsCodeApi();
const get=id=>document.getElementById(id);
const query=get("search"),chats=get("chats"),note=get("note");
const clock=new Intl.DateTimeFormat("ru",{hour:"2-digit",minute:"2-digit"});
const calendar=new Intl.DateTimeFormat("ru",{day:"numeric",month:"short"});
let historyPage={loading:true,data:[]},busy=false,prior=false;
for(const id of ["recent","prior"])get(id).onclick=()=>{prior=id==="prior";render();};
const send=(type,id)=>{if(!busy)api.postMessage({type,id});};
for(const name of ["refresh","more","all","projects","login"])get(name).onclick=()=>send(name);
function element(tag,text,cls){
    const e=document.createElement(tag);e.textContent=text;
    if(cls)e.className=cls;
    return e;
}
function render(){
    const filter=query.value.trim().toLocaleLowerCase();
    const focused=document.activeElement?.dataset?.id;
    const start=new Date().setHours(0,0,0,0),yesterday=new Date(start);yesterday.setDate(yesterday.getDate()-1);
    chats.replaceChildren();
    const count=historyPage.data.filter(t=>t.prior).length;
    if(!count)prior=false;
    get("views").hidden=!count;
    get("recent").setAttribute("aria-pressed",String(!prior));
    get("prior").setAttribute("aria-pressed",String(prior));
    get("prior").textContent="Прежние · "+count;
    let group,restore;
    for(const t of historyPage.data){
        if(!!t.prior!==prior)continue;
        if(![t.title,t.project].join(" ").toLocaleLowerCase().includes(filter))continue;
        const stamp=Number(t.updatedAt),date=new Date(stamp<1e12?stamp*1000:stamp);
        const valid=Number.isFinite(date.getTime())&&stamp>0;
        const label=!valid?"Без даты":date>=start?"Сегодня":date>=yesterday?"Вчера":"Ранее";
        if(group!==label){group=label;chats.append(element("h2",group));}
        const b=element("button","","row");
        b.dataset.id=t.id;b.title=t.title;b.onclick=()=>send("direct",t.id);
        const time=element("time",valid?(date>=yesterday?clock:calendar).format(date):"");
        if(valid){time.dateTime=date.toISOString();time.title=date.toLocaleString("ru");}
        b.append(element("span",t.title,"title"),element("span",t.project,"project"),time);
        chats.append(b);
        if(t.id===focused)restore=b;
    }
    get("machine").textContent=historyPage.name||"";
    get("sign").hidden=!historyPage.login;
    get("more").hidden=!historyPage.more;
    note.textContent=historyPage.error||(historyPage.loading?"Загружаю чаты…":group||historyPage.login?"":
        filter?"В загруженных чатах совпадений нет.":"На этом компьютере пока нет чатов.");
    controls();
    if(restore)restore.focus({preventScroll:true});
}
function controls(){
    for(const b of document.querySelectorAll("button"))b.disabled=busy||historyPage.loading&&b.id==="more";
}
query.oninput=render;
document.addEventListener("keydown",event=>{
    if(busy||event.ctrlKey||event.metaKey||event.altKey)return;
    const rows=[...chats.querySelectorAll("button")],active=rows.indexOf(document.activeElement);
    if(event.key==="Enter"&&document.activeElement===query){event.preventDefault();rows[0]?.click();}
    else if(event.key==="Escape"){query.value="";query.focus();render();}
    else if(["ArrowDown","ArrowUp"].includes(event.key)&&(active>=0||document.activeElement===query)){
        event.preventDefault();
        const index=active+(event.key==="ArrowDown"?1:-1);
        const dest=index<0?query:rows[index];
        dest?.focus();dest?.scrollIntoView({block:"center"});
    }
});
window.addEventListener("message",({data:m})=>{
    if(m.type==="history"){historyPage=m;render();}
    if(m.type==="busy"){busy=true;note.textContent=m.id?"Открываю чат…":"Проверяю вход…";controls();}
    if(m.type==="ready"){busy=false;controls();if(!historyPage.error&&!historyPage.loading)note.textContent=historyPage.notice||"";}
    if(m.type==="error"){historyPage.loading=false;note.textContent=historyPage.notice=m.message;controls();}
});
query.focus();
send("ready");
