"use strict";
(()=>{
    const api=window.harborApi,by=id=>document.getElementById(id);
    const states={working:"Работает",idle:"Свободен",waiting:"Ждёт ответа",moving:"Перенос",route:"Проверьте проект",done:"Готово",stopped:"Остановлено"};
    let hosts=[],busy=false,last="";
    const send=(type,props={})=>{if(!busy)api.postMessage({type,...props});};
    function element(tag,label,cls){
        const el=document.createElement(tag);
        if(label!==undefined)el.textContent=label;
        if(cls)el.className=cls;
        return el;
    }
    const active=h=>h.rows.filter(r=>r.active).length;
    const rank=t=>t.state==="waiting"?0:t.active?1:2;
    function card(h,t){
        const row=element("article"),info=element("div"),meta=element("div",null,"meta"),actions=element("div",null,"actions");
        const button=(type,label,cls)=>{
            const b=element("button",label,cls);
            b.dataset.key=h.id+"/"+t.id+"/"+type;
            b.disabled=busy;
            b.onclick=()=>send(type,{host:h.id,id:t.id});
            return b;
        };
        meta.append(element("span",states[t.state]||"Нет данных","state "+t.state));
        if(t.origin)meta.append(element("span","Из "+t.origin));
        if(Number.isFinite(t.percent))meta.append(element("span","Контекст "+t.percent+"%","meter"));
        const title=button("open",t.title,"title");title.title="Открыть · "+t.title;
        info.append(meta,title);
        const folder=element("small",undefined,"folder");
        if(t.ssh)folder.append(element("span","SSH · "+t.project+"   ","ssh"));
        folder.append(document.createTextNode(t.folder||"Путь недоступен"));
        info.append(folder);
        if(t.active&&t.task)info.append(element("div",t.task,"muted"));
        if(t.movable){
            actions.append(button("move","Перенести","minor"),button("swap","Обменять","minor"));
        }else actions.append(button("open",t.state==="waiting"?"Ответить":"Открыть",t.state==="waiting"?"":"minor"));
        row.append(info,actions);return row;
    }
    function render(){
        const list=by("list"),fragment=document.createDocumentFragment(),focus=document.activeElement?.dataset?.key;
        const query=by("search").value.trim().toLowerCase();
        const online=hosts.filter(h=>!h.offline&&!h.loading);
        by("count").textContent=online.length+" из "+hosts.length+" ПК на связи · активных задач "+online.reduce((n,h)=>n+active(h),0);
        const current=api.getState()||{};
        for(const h of hosts){
            const section=element("section"),header=element("div",null,"head");
            header.append(element("h2",h.name),element("span",h.loading?"Подключение…":h.offline?"Нет связи":"Активно "+active(h)+" · всего "+h.rows.length+(h.more?"+":"")));
            section.append(header);
            if(h.loading){fragment.append(section);continue;}
            const rows=h.rows.filter(t=>(!by("active").checked||t.active)&&[h.name,t.title,t.folder,t.project].join(" ").toLowerCase().includes(query))
                .sort((a,b)=>rank(a)-rank(b));
            if(h.offline)section.append(element("small",h.issue||"Проверьте подключение и версии Harbor на обоих ПК."));
            else if(!rows.length)section.append(element("small",query||by("active").checked?"Нет совпадений":"Здесь пока нет чатов"));
            const count=current[h.id]||Math.max(6,active(h));
            for(const t of rows.slice(0,count))section.append(card(h,t));
            if(count<rows.length){
                const more=element("button","Ещё чаты · "+(rows.length-count),"minor");
                more.onclick=()=>{api.setState({...api.getState(),[h.id]:count+20});render();};
                section.append(more);
            }
            if(h.more)section.append(element("small","Показаны 500 последних чатов и активные задачи."));
            fragment.append(section);
        }
        list.replaceChildren(fragment);
        if(focus)[...list.querySelectorAll("button")].find(b=>b.dataset.key===focus)?.focus({preventScroll:true});
        by("refresh").disabled=busy;
    }
    function history(entries,limit=entries.length){
        by("history").hidden=!entries.length;
        const box=by("events");box.replaceChildren();
        const pending=entries.filter(e=>!["done","stopped"].includes(e.phase)).length;
        if(pending)by("history").open=true;
        for(const e of entries.slice(0,limit)){
            const state=e.phase==="done"?"Завершено":e.phase==="stopped"?"Остановлено":"Проверьте оба ПК";
            const rows=e.legs.map(r=>[
                r.from+" → "+r.to+"   ·   "+r.project+"   "+r.path,
                "Исходный чат "+r.source+(r.restored?" · восстановлен":r.archived?" · в архиве":""),
                r.target&&"Продолжение "+r.target+(r.rolledBack?" · в архиве":""),
                r.published&&e.phase!=="done"&&"Проверьте папку назначения. Harbor не удаляет готовые копии."
            ].filter(Boolean).join("\n"));
            const record=element("div",[new Date(e.time).toLocaleString()+" · "+state+(e.via==="chat"?" · По фразе из чата":""),...rows].join("\n"),
                ["done","stopped"].includes(e.phase)?"":"warn");
            if(e.phase==="done")for(const leg of e.legs)if(leg.target&&!leg.rolledBack){
                const next=element("button","Открыть на "+leg.to,"minor");
                next.onclick=()=>send("continuation",{id:e.id,target:leg.target});
                record.append(element("br"),next);
            }
            if(e.legs.some(r=>r.attempt)){
                const check=element("button","Сверить с Codex","minor");
                check.onclick=()=>send("inspect",{id:e.id});
                record.append(element("br"),check);
            }
            box.append(record);
        }
        if(entries.length>limit){
            const more=element("button","Показать ещё","minor");
            more.onclick=()=>send("history");
            box.append(more);
        }
    }
    window.addEventListener("message",({data:m})=>{
        if(m?.type==="board"){
            const next=JSON.stringify(m);
            if(last===next)return;
            last=next;hosts=m.hosts;by("notice").textContent="";
            const rows=hosts.flatMap(h=>(h.events||[]).map(e=>({...e,h}))).sort((a,b)=>b.at-a.at);
            by("inbox").hidden=!rows.length;
            by("recent").replaceChildren(...rows.slice(0,100).map(e=>{
                const t=e.h.rows.find(r=>r.id===e.id);
                const label={question:"Запрос ответа",done:"Ответ готов",failed:"Ошибка"}[e.kind];
                const b=element("button",[new Date(e.at).toLocaleString("ru-RU"),e.h.name,label,t?.title||"Чат недоступен"].join(" · "),"minor");
                b.disabled=!t;
                b.onclick=()=>send("open",{host:e.h.id,id:e.id});
                return b;
            }));
            history(m.history,m.historySize);render();
        }
        if(m?.type==="notice")by("notice").textContent=m.text;
        if(m?.type==="busy"){busy=m.value;render();}
    });
    by("refresh").onclick=()=>send("refresh");
    by("active").onchange=render;by("search").oninput=render;
    document.addEventListener("visibilitychange",()=>{if(!document.hidden)send("refresh");});
    send("refresh");
})();
