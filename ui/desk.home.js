"use strict";
const api=acquireVsCodeApi();
const get=id=>document.getElementById(id);
const query=get("search"),chats=get("chats"),note=get("note");
const clock=new Intl.DateTimeFormat("ru",{hour:"2-digit",minute:"2-digit"});
const calendar=new Intl.DateTimeFormat("ru",{day:"numeric",month:"short"});
let historyPage={loading:true,data:[]},busy=false,prior=false;
let scope,preview,focusId;
const stampLabel=new Intl.DateTimeFormat("ru",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
function retired(t){
    const time=t.leftAt||t.lastActive;
    return [t.archived?"В архиве":"",time?(t.leftAt?"В прежних с ":"Последняя активность · ")+stampLabel.format(time):"Дата неизвестна"].filter(Boolean).join(" · ");
}
function choose(old,id){
    prior=old;scope=id;query.value="";render();window.scrollTo(0,0);query.focus();
}
for(const id of ["recent","prior"])get(id).onclick=()=>choose(id==="prior");
get("scope").onclick=()=>choose(false);
get("back").onclick=()=>{send("back");preview=undefined;get("messages").replaceChildren();render();};
get("resume").onclick=()=>send("resume",preview.id);
get("earlier").onclick=()=>send("earlier",preview.id);
const send=(type,id)=>{if(!busy)api.postMessage({type,id});};
for(const name of ["refresh","more","all","tasks","office","projects","login"])get(name).onclick=()=>{
    if(name==="refresh"){scope=preview=undefined;prior=false;get("messages").replaceChildren();}
    send(name);
};
function element(tag,text,cls){
    const e=document.createElement(tag);e.textContent=text;
    if(cls)e.className=cls;
    return e;
}
function render(){
    get("preview").hidden=get("reader").hidden=!preview;
    get("find").hidden=chats.hidden=!!preview;
    if(preview){
        get("views").hidden=get("scope").hidden=get("more").hidden=get("sign").hidden=true;
        get("versionTitle").textContent=preview.original||preview.title;
        get("when").textContent=retired(preview);
        get("resume").textContent=preview.archived?"Восстановить и продолжить":"Продолжить в этой версии";
        note.textContent=historyPage.error||"";controls();return;
    }
    const filter=query.value.trim().toLocaleLowerCase();
    const focused=focusId||document.activeElement?.dataset?.id;
    focusId=undefined;
    const start=new Date().setHours(0,0,0,0),yesterday=new Date(start);yesterday.setDate(yesterday.getDate()-1);
    chats.replaceChildren();
    const count=historyPage.data.filter(t=>t.prior).length;
    if(!count){prior=false;scope=undefined;}
    const selected=historyPage.data.find(t=>t.id===scope);
    get("scope").hidden=!selected;
    if(selected)get("scope").textContent="← "+selected.title;
    get("views").hidden=!count;
    get("recent").setAttribute("aria-pressed",String(!prior));
    get("prior").setAttribute("aria-pressed",String(prior));
    get("prior").textContent="Прежние · "+count;
    let group,restore;
    const entries=prior?[...historyPage.data].sort((a,b)=>(b.leftAt||b.lastActive||0)-(a.leftAt||a.lastActive||0)):historyPage.data;
    for(const t of entries){
        if(!!t.prior!==prior)continue;
        if(scope&&t.currentId!==scope)continue;
        if(![t.title,t.original,t.project].join(" ").toLocaleLowerCase().includes(filter))continue;
        const stamp=Number(t.updatedAt),date=new Date(stamp<1e12?stamp*1000:stamp);
        const valid=Number.isFinite(date.getTime())&&stamp>0;
        const label=prior?"История версий":!valid?"Без даты":date>=start?"Сегодня":date>=yesterday?"Вчера":"Ранее";
        if(group!==label){group=label;chats.append(element("h2",group));}
        const b=element("button","","row");
        const name=prior?(t.original||t.title):t.title;
        b.dataset.id=t.id;b.title=prior?name+" · "+retired(t):name;b.onclick=()=>send("direct",t.id);
        const time=element("time",valid?(date>=yesterday?clock:calendar).format(date):"");
        if(valid){time.dateTime=date.toISOString();time.title=date.toLocaleString("ru");}
        b.append(element("span",name,"title"),element("span",prior?retired(t):t.project,"project"));
        if(!prior)b.append(time);
        const row=element("div","","entry");
        row.append(b);
        if(!prior&&t.versions){
            const versions=element("button","","versions");
            versions.title="История версий · "+t.versions;
            versions.setAttribute("aria-label",versions.title+" · "+name);
            versions.append(element("span","↶"),document.createTextNode(String(t.versions)));
            versions.onclick=()=>choose(true,t.id);
            row.append(versions);
        }
        chats.append(row);
        if(t.id===focused)restore=b;
    }
    get("machine").textContent=historyPage.name||"";
    get("sign").hidden=!historyPage.login;
    get("more").hidden=!historyPage.more;
    note.textContent=historyPage.error||historyPage.notice||(historyPage.loading?"Загружаю чаты…":group||historyPage.login?"":
        filter?"В загруженных чатах совпадений нет.":"На этом компьютере пока нет чатов.");
    controls();
    if(restore)restore.focus({preventScroll:true});
}
function controls(){
    for(const b of document.querySelectorAll("main button"))b.disabled=busy||historyPage.loading&&b.id==="more";
}
query.oninput=render;
document.addEventListener("keydown",event=>{
    if(get("memory").open||busy||event.ctrlKey||event.metaKey||event.altKey)return;
    if(preview){if(event.key==="Escape")get("back").click();return;}
    const rows=[...chats.querySelectorAll(".row")],active=rows.indexOf(document.activeElement);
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
    if(m.type==="history"){
        historyPage=m;
        if(preview){
            preview=m.data.find(t=>t.id===preview.id&&t.prior);
            if(!preview)get("messages").replaceChildren();
        }
        render();
    }
    if(m.type==="version"){
        const t=historyPage.data.find(t=>t.id===m.id&&t.prior);
        if(!t)return;
        preview=t;focusId=t.id;
        const messages=get("messages"),height=document.documentElement.scrollHeight;
        if(!m.append)messages.replaceChildren();
        get("earlier").hidden=!m.more;
        const fragment=document.createDocumentFragment();
        for(const entry of m.messages){
            const article=element("article","","message");
            article.append(element("b",entry.user?"Вы":"Codex"),element("div",entry.text));
            fragment.append(article);
        }
        messages.prepend(fragment);
        if(!messages.children.length)messages.append(element("p","В этой части чата нет текстовых сообщений."));
        render();
        if(!m.append)window.scrollTo(0,document.documentElement.scrollHeight);
        else window.scrollBy(0,document.documentElement.scrollHeight-height);
    }
    if(m.type==="busy"){busy=true;historyPage.error="";note.textContent=m.id?"Открываю чат…":"Проверяю вход…";controls();}
    if(m.type==="ready"){busy=false;controls();if(!historyPage.error&&!historyPage.loading)note.textContent=historyPage.notice||"";}
    if(m.type==="error"){historyPage.loading=false;note.textContent=historyPage.notice=m.message;controls();}
});
query.focus();
send("ready");

const memory=get("memory"),hits=get("hits"),statusLine=get("memoryStatus"),readMemory=get("readMemory");
const timelineLabels={prior:"В прежних",current:"Актуальный",archive:"В архиве",restore:"Восстановлен"};
const items=new Map();
let selectedMemory,working=false,summary="";
function searching(on){
    working=on;
    for(const id of ["searchNow","olderMemory","scanMore","latestMemory","toResults"])get(id).disabled=on;
}
function results(){
    selectedMemory=null;
    get("memoryText").replaceChildren();
    hits.hidden=get("searchMemory").hidden=false;
    readMemory.hidden=true;
    get("scanMore").hidden=!hits.dataset.more;
    statusLine.textContent=summary;
}
function findMemory(more){
    if(working)return;
    const time=(id,exclusive)=>{
        if(!get(id).value)return null;
        const t=new Date(get(id).value+"T00:00:00");
        if(exclusive)t.setDate(t.getDate()+1);
        return t.getTime();
    };
    if(!more){
        items.clear();hits.replaceChildren();delete hits.dataset.more;
        results();
    }
    searching(true);
    statusLine.textContent="Проверяю историю…";
    api.postMessage({type:more?"archiveMore":"archiveFind",host:get("source").value,text:get("phrase").value,
        project:get("project").value,since:time("fromDate"),until:time("toDate",true),onlyOld:get("onlyOld").checked});
}
function requestPage(extra){
    if(working||!selectedMemory)return;
    searching(true);
    statusLine.textContent="Загружаю сообщения…";
    api.postMessage({type:"archiveRead",token:selectedMemory.token,...extra});
}
get("archive").onclick=()=>{
    if(busy)return;
    searching(true);summary="Подключаюсь…";results();memory.showModal();
    api.postMessage({type:"archiveOpen"});
};
get("searchMemory").onsubmit=e=>{e.preventDefault();findMemory(false);};
get("scanMore").onclick=()=>findMemory(true);
get("leaveMemory").onclick=()=>memory.close();
get("toResults").onclick=results;
get("latestMemory").onclick=()=>requestPage({latest:true});
get("olderMemory").onclick=()=>requestPage({older:true});
memory.onclose=()=>{
    items.clear();hits.replaceChildren();delete hits.dataset.more;
    get("searchMemory").reset();get("timeline").replaceChildren();get("memoryTitle").textContent="";
    results();api.postMessage({type:"archiveClose"});
};
function eventLine(item){
    return timelineLabels[item.kind]+" · "+stampLabel.format(item.at);
}
window.addEventListener("message",({data:m})=>{
    if(!memory.open)return;
    if(m.type==="archiveHosts"){
        const s=get("source");
        s.replaceChildren(new Option("Все компьютеры",""));
        for(const h of m.hosts)s.add(new Option(h.name,h.id));
        searching(false);get("phrase").focus();findMemory(false);
    }else if(m.type==="archiveHit"){
        const t=m.item;
        items.set(t.token,t);
        const b=element("button","","result");
        const last=t.events.at(-1),date=last?eventLine(last):t.activity?"Последняя активность · "+stampLabel.format(t.activity):"Дата неизвестна";
        const status=t.archived?"Архив":t.prior?"Прежний":"Актуальный";
        b.append(element("strong",t.title),element("small",[t.machine,t.project,status,date].join(" · ")));
        if(t.excerpt)b.append(element("span",t.excerpt));
        b.onclick=()=>{
            if(working)return;
            selectedMemory=t;
            get("memoryTitle").textContent=[t.title,t.machine,t.project].join(" · ");
            get("timeline").replaceChildren(...t.events.map(e=>element("div",eventLine(e))));
            readMemory.hidden=false;
            get("searchMemory").hidden=hits.hidden=get("scanMore").hidden=true;
            get("olderMemory").hidden=true;
            get("memoryText").replaceChildren();
            requestPage({});
        };
        hits.append(b);
        statusLine.textContent="Проверяю историю… Найдено чатов · "+items.size;
    }else if(m.type==="archiveDone"){
        summary="Найдено чатов · "+m.count+(m.more?" · Остались страницы":"")+
            (m.failed.length?" · Нет данных от "+m.failed.join(", "):"")+(m.skipped?" · Не прочитано "+m.skipped:"");
        hits.dataset.more=m.more?"yes":"";
        searching(false);results();
    }else if(m.type==="archivePage"&&selectedMemory?.token===m.token){
        const text=get("memoryText");
        const rows=m.messages.map(msg=>{
            const msgRow=element("article","");
            msgRow.append(element("strong",msg.user?"Вы":"Codex"),element("div",msg.text));return msgRow;
        });
        if(m.older)text.prepend(...rows);else text.replaceChildren(...rows);
        get("olderMemory").hidden=!m.more;
        statusLine.textContent="Только чтение · история не изменяется";
        searching(false);
    }else if(m.type==="archiveError"){
        searching(false);statusLine.textContent="История изменилась или недоступна. Повторите поиск.";
    }
});
