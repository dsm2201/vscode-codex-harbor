"use strict";
(()=>{
const api=acquireVsCodeApi();
const $=id=>document.getElementById(id);
const send=(type,more={})=>api.postMessage({type,...more});
const el=(tag,cls,text)=>{
    const n=document.createElement(tag);
    if(cls)n.className=cls;
    if(text)n.textContent=text;
    return n;
};
const button=(text,action,cls)=>{
    const node=el("button",cls,text);
    node.onclick=action;
    return node;
};
let hosts=[],slots=[],mode="columns",busy=false;
const machine=s=>hosts.find(h=>h.id===s.host);
const selected=()=>slots.filter(s=>s.id&&machine(s)?.data.some(t=>t.id===s.id));
const used=(id,slot)=>slots.some(s=>s!==slot&&s.id===id);
function footer(){
    const n=selected().length;
    const online=hosts.filter(h=>!h.loading&&!h.error).length;
    $("status").textContent="Каталоги чатов · "+online+" / "+hosts.length;
    $("status").classList.toggle("ready",online===hosts.length);
    $("summary").textContent=busy?"Проверяю чаты и открываю вкладки…":n===0?"Выбери хотя бы один чат":selected().map(s=>machine(s).name).join("   ·   ");
    $("note").textContent=busy?"Вкладки загружаются по очереди.":"Повторный щелчок снимает выбор. Тяни за границы вкладок для настройки ширины.";
    $("open").textContent=busy?"Открываю…":n===1?"Открыть чат →":n?"Открыть "+n+" чата →":"Открыть чаты →";
    $("open").disabled=busy||!n||new Set(selected().map(s=>s.id)).size!==n;
    $("refresh").disabled=busy||hosts.some(h=>h.loading);
    $("panels").disabled=busy||n!==3;
    for(const id of ["columns","panels"])$(id).setAttribute("aria-pressed",String((n===3?mode:"columns")===id));
    $("cards").inert=busy;
}
function list(s,node){
    const h=machine(s),pos=node.scrollTop;
    node.replaceChildren();
    if(!h)return;
    if(h.loading&&!h.data.length){node.append(el("div","empty","Загружаю чаты…"));return;}
    if(h.error)node.append(el("div","empty err",h.error));
    const count=h.data.filter(t=>t.prior).length;
    if(count)node.append(button(s.history?"Только актуальные":"Показать прежние · "+count,()=>{
        s.history=!s.history;list(s,node);
    }));
    let found=0;
    for(const t of h.data){
        if(t.prior&&!s.history&&s.id!==t.id)continue;
        if(![t.title,t.cwd].join(" ").toLocaleLowerCase().includes(s.search.toLocaleLowerCase().trim()))continue;
        found++;
        const b=button("",()=>{
            s.id=t.id===s.id?null:t.id;
            s.manual=true;
            $("error").hidden=true;
            updateLists();
        },"thread");
        const other=used(t.id,s);
        b.disabled=other;
        b.title=other?"Уже открыт в соседней колонке":t.title+"\n"+t.cwd;
        b.setAttribute("aria-pressed",String(t.id===s.id));
        const when=t.updatedAt?new Date(t.updatedAt*1000).toLocaleString("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):"";
        const stamp=t.leftAt||t.lastActive;
        const label=t.prior&&stamp?(t.leftAt?"В прежних с ":"Последняя активность · ")+new Date(stamp).toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"short"}):when;
        b.append(el("strong","",t.prior?t.original||t.title:t.title),el("small","",[t.project,label].filter(Boolean).join(" · ")));
        node.append(b);
    }
    if(!h.error&&!found)node.append(el("div","empty",s.search?"Ничего не найдено":"На этом ПК пока нет чатов"));
    if(h.next){
        const more=button(h.loading?"Загружаю…":"Ещё чаты",()=>send("more",{host:h.id}));
        more.disabled=h.loading;node.append(more);
    }
    node.scrollTop=pos;
}
function updateLists(){
    slots.forEach((s,i)=>list(s,$("list"+i)));
    footer();
}
function paintSession(node,v){
    if(!node||!v)return;
    node.className="session "+v.tone;
    node.textContent=[v.label,v.via].filter(Boolean).join(" · ");
    node.title=v.summary+"\n"+v.detail;
    node.setAttribute("aria-label",node.title);
}
function render(){
    $("cards").replaceChildren();
    for(const [i,s] of slots.entries()){
        const h=machine(s);
        const box=el("article"),head=el("div","head"),host=el("select");
        host.setAttribute("aria-label","Компьютер в колонке "+(i+1));
        for(const v of hosts)host.add(new Option(v.name,v.id));
        host.value=s.host;
        host.onchange=()=>{
            s.host=host.value;
            s.manual=true;
            s.id=machine(s).data.find(t=>!used(t.id,s))?.id||null;
            s.search="";
            render();
        };
        head.append(el("small","","0"+(i+1)),host,el("span","transport",h.local?"Этот ПК":"SSH"));
        const session=el("div","session muted","Проверяю…");
        session.id="session"+i;
        paintSession(session,h.session);
        const search=el("input");
        search.type="search";search.placeholder="Чат или проект";search.value=s.search;
        const entries=el("div","list");entries.id="list"+i;
        search.oninput=()=>{s.search=search.value;list(s,entries);};
        const account=el("div","identity",h.account||"");
        account.title=h.account||"";
        account.hidden=!h.account;
        box.append(head,session,account,search,entries);
        $("cards").append(box);
    }
    updateLists();
}
window.addEventListener("message",e=>{
    const m=e.data;
    if(m.type==="catalog"){
        hosts=m.hosts;
        if(!slots.length){
            mode=m.mode;
            slots=Array.from({length:3},(_,i)=>{
                const p=m.pins[i],h=hosts.find(x=>x.id===p?.host)||hosts[i%hosts.length];
                return {host:h.id,id:h.id===p?.host?p.id:null,manual:!!m.pins.length,search:""};
            });
        }
        for(const [i,s] of slots.entries()){
            if(!machine(s)){s.host=hosts[i%hosts.length].id;s.id=null;}
            if(!s.manual&&!s.id)s.id=machine(s).data.find(t=>!t.prior&&!used(t.id,s))?.id||null;
        }
        render();
    }else if(m.type==="sessions"){
        const h=hosts.find(v=>v.id===m.id);
        if(!h)return;
        h.session=m.value;
        slots.forEach((s,i)=>{if(s.host===h.id)paintSession($("session"+i),h.session);});
    }else if(m.type==="error"){
        busy=false;
        $("error").hidden=false;
        $("error").textContent=m.message;
        if(!hosts.length)$("cards").replaceChildren();
        footer();
    }else if(m.type==="busy"||m.type==="ready"){busy=m.type==="busy";footer();}
});
$("refresh").onclick=()=>{$("error").hidden=true;send("refresh");};
$("setup").onclick=()=>send("setup");
$("open").onclick=()=>{
    if(!busy)send("open",{mode,items:selected().map(({host,id})=>({host,id}))});
};
for(const name of ["columns","panels"])$(name).onclick=()=>{mode=name;footer();};
send("ready");
})();
