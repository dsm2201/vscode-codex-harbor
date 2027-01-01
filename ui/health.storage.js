"use strict";
(()=>{
    if(!window.harborApi)return;
    const box=$("#storage"),switcher=$("#storageTabs"),tab=$("#storageTab"),health=$("#healthTab");
    switcher.hidden=false;
    let selected="",hosts=[],started=false,notice="",en=false;
    const tr=(ru,english)=>en?english:ru;
    const send=(op,rest={})=>api.postMessage({action:"storage",op,...rest});
    const bytes=n=>{
        if(!n)return "0";
        const gi=Math.abs(n)>=1024**3,mi=Math.abs(n)>=1024**2;
        return (n/(gi?1024**3:mi?1024**2:1024)).toLocaleString(en?"en-US":"ru-RU",{maximumFractionDigits:gi?2:1})+
            " "+(gi?tr("ГиБ","GiB"):mi?tr("МиБ","MiB"):tr("КиБ","KiB"));
    };
    const muted=t=>el("span","sub",t);
    const line=(...children)=>group("div","line",...children);
    const metric=(label,value)=>group("div","diskMetric",muted(label),el("strong","",value));
    const pct=d=>100*d.free/d.total;
    const severity=d=>pct(d)<10?"critical":pct(d)<15?"warning":"healthy";
    const percent=d=>pct(d).toLocaleString(en?"en-US":"ru-RU",{maximumFractionDigits:1})+"%";
    function bar(d){
        const p=el("progress","volume "+severity(d));
        p.max=d.total;p.value=d.total-d.free;
        p.setAttribute("aria-label",tr("Занято на ","Used on ")+d.drive);
        return p;
    }
    function btn(op,title,cls=""){
        const b=el("button",cls,title);
        b.type="button";b.dataset.storage=op;
        return b;
    }
    function show(storage){
        box.hidden=!storage;$("#root").hidden=storage;
        tab.setAttribute("aria-pressed",String(storage));health.setAttribute("aria-pressed",String(!storage));
        if(storage&&!started){started=true;send("scan");}
        if(storage)render();
    }
    tab.onclick=()=>show(true);
    health.onclick=()=>show(false);
    function card(host){
        const b=btn("pick","","diskHost");
        b.dataset.host=host.id;b.setAttribute("aria-pressed",String(host.id===selected));
        const v=host.view,d=v?.drives.find(x=>x.drive===v.system);
        const title=el("strong","",host.name);
        b.append(line(title,muted(d?.drive||"")));
        if(host.loading||host.problem||!d){
            b.append(muted(host.loading?tr("Идёт проверка…","Checking…"):tr("Нужна проверка","Check connection")));
        }else{
            b.classList.add(severity(d));
            b.append(group("div","diskValue",el("b","",bytes(d.free)),muted(tr("свободно","free"))),
                bar(d),line(muted(tr("Всего ","Total ")+bytes(d.total)),el("span","diskStatus",percent(d))));
        }
        return b;
    }
    const labels={
        active:["Активные чаты","Active chats"],archive:["Архивы","Archives"],codex:["Другие данные Codex","Other Codex data"],
        extensions:["Расширения VS Code","VS Code extensions"],packages:["Установочные пакеты","Installers"],
        web:["Данные веб-приложений","Web app data"],editor:["Остальное в VS Code","Other VS Code data"]
    };
    function breakdown(v){
        const rows=group("div","diskList");
        const max=Math.max(1,...Object.values(v.groups));
        for(const [key,n] of Object.entries(v.groups).sort((a,b)=>b[1]-a[1])){
            if(!Object.hasOwn(labels,key))continue;
            const name=tr(...labels[key]);
            const p=el("progress","volume");p.max=max;p.value=n;p.setAttribute("aria-label",name);
            rows.append(group("div","diskRow",el("span","",name),p,el("span","amount",bytes(n))));
        }
        return rows;
    }
    function largest(v){
        const rows=group("div","diskList");
        for(const t of v.top){
            const name=el("span","logName",t.title);name.title=t.title;
            const size=el("span","amount",bytes(t.size));
            const meta=t.archive?tr("Архив","Archive"):tr("Чат","Chat");
            const saved=t.allocated<t.size?tr(" · на диске "," · on disk ")+bytes(t.allocated):"";
            rows.append(group("div","chatSize",group("div","",name,el("small","sub",meta+saved)),size));
        }
        if(!v.top.length)rows.append(muted(tr("Нет доступных чатов","No chats available")));
        return rows;
    }
    function operation(name,desc,...buttons){
        return group("div","diskOp",group("div","",el("h3","",name),el("p","sub",desc)),group("div","buttons",...buttons));
    }
    function controls(v,h){
        const area=group("section","diskActions");
        const target=v.target;
        if(!v.phase){
            const choice=el("select","driveChoice");
            choice.setAttribute("aria-label",tr("Диск для копий и переноса","Backup and destination drive"));
            if(!target)choice.add(new Option(tr("Выберите диск","Choose a drive"),""));
            for(const drive of v.choices){
                const d=v.drives.find(x=>x.drive===drive);
                choice.add(new Option(drive+" · "+bytes(d.free)+tr(" свободно"," free"),drive));
            }
            choice.value=target;
            area.append(operation(tr("Диск для копий и переноса","Backup and destination"),
                v.choices.length?tr("Свой выбор для каждого ПК. Смена диска не переносит файлы.","Per PC. Selecting a drive does not move files."):
                tr("Нужен второй локальный том NTFS.","A second local NTFS volume is required."),v.choices.length&&choice));
        }
        if(!v.phase&&!v.unavailable){
            const help=v.compressedBytes?tr("Сэкономлено на диске ","Disk savings ")+bytes(v.compressedBytes)+". ":"";
            const msg=v.eligible?tr("Можно сжать ","Eligible ")+bytes(v.eligible)+tr(" после проверки копии."," after verifying the backup."):
                tr("Подходят свободные архивы старше суток от 64 КиБ.","Idle archives over a day old and at least 64 KiB qualify.");
            area.append(operation(tr("Сжатие архивов NTFS","NTFS archive compression"),help+(v.allocationOK?msg:tr("Не удалось измерить файлы.","Cannot measure files.")),
                target&&v.eligible&&btn("compress",tr("Сжать архивы","Compress"),"storageMain"),
                v.reversible&&btn("expand",tr("Снять сжатие","Decompress"))));
        }
        area.append(operation(tr("Очистка пакетов","Installer cleanup"),
            tr("Только скачанные пакеты расширений старше 30 дней. Доступно ","Downloaded extension installers older than 30 days only. Available ")+bytes(v.cleanable)+
            (v.lastClean?.count?tr(". Удалено в прошлый раз ",". Last cleanup ")+bytes(v.lastClean.bytes):""),
            v.cleanable&&btn("clean",tr("Очистить","Clean")),btn("auto",v.auto?tr("Автоочистка включена","Auto cleanup on"):tr("Включить автоочистку","Enable auto cleanup"),v.auto?"storageMain":"")));
        const mounted=v.phase==="mounted";
        const desc=h.local?tr("Для переноса или возврата откройте эту страницу с другого ПК. Закройте VS Code и Codex на целевом ПК.","To move or roll back, open this page from another PC. Close VS Code and Codex on the target PC."):
            tr("Закройте VS Code, Codex и фоновый Harbor на целевом ПК. Дождитесь выхода фоновых процессов.","Close VS Code, Codex and background Harbor on the target. Wait until all writers exit.");
        const status=mounted?(v.released?tr("Резервная копия сохранена. ","Backup retained. "):
            tr("После проверки чатов можно убрать старые копии с ","After checking chats, you can remove duplicates on ")+v.system+" ("+bytes(v.parked)+"). "):
            tr("Активные чаты и архив перемещаются вместе. ","Chats and archives move together. ");
        const w=v.writers;
        const pending=w?.count&&[w.editor&&"VS Code",w.codex&&"Codex",w.tray&&"Harbor Tray",
            w.clients&&tr("подключений Harbor по сети · ","remote Harbor connections · ")+w.clients].filter(Boolean).join(", ");
        const state=w?.count?tr("Переносу мешают ","Still active on this PC · ")+(pending||tr("фоновые службы Harbor","background services"))+
            tr(". После закрытия нажмите «Обновить». ",". After closing them, select Refresh. "):"";
        const history=operation(tr("История на ","History on ")+v.source,state+status+desc,
            !h.local&&!v.phase&&target&&!v.unavailable&&btn("move",tr("Перенести на ","Move to ")+target),
            !h.local&&mounted&&!v.released&&!v.unavailable&&btn("finalize",tr("Освободить место","Release space")),
            !h.local&&v.phase&&btn("rollback",tr("Вернуть на ","Return to ")+v.system));
        area.append(history);
        for(const n of area.querySelectorAll("button,select"))n.disabled=!!h.working;
        if(w?.count)for(const b of history.querySelectorAll("button"))b.disabled=true;
        return area;
    }
    function render(){
        const h=hosts.find(x=>x.id===selected),v=h?.view;
        const refresh=btn("scan",tr("Обновить","Refresh"));
        const busy=hosts.some(h=>h.loading||h.working);
        refresh.disabled=busy;
        const pieces=[line(el("h1","",tr("Хранилище","Storage")),refresh),
            muted(tr("Свободное место на системных дисках. Предупреждение ниже 15%, критический уровень ниже 10%.","Free space on system drives. Warning below 15%, critical below 10%.")),
            group("div","diskHosts",...hosts.map(card))];
        if(notice||h?.problem||h?.working||h?.message||h?.loading){
            const msg=notice||h?.problem||h?.working||h?.message||tr("Подсчитываем размеры папок…","Measuring folders…");
            const n=el("div","storageNote"+(h?.problem?" issue":""),msg);n.setAttribute("role","status");pieces.push(n);
        }
        if(v&&!h.problem){
            const growth=n=>n===null?tr("Собираем данные","Collecting data"):(n>0?"+":"")+bytes(n);
            pieces.push(el("h2","",h.name+tr(" · Codex и VS Code"," · Codex and VS Code")));
            if(v.reason||v.partial)pieces.push(el("p","storageNote issue",v.reason||tr("Часть файлов недоступна. Объём может быть неполным.","Some files could not be measured.")));
            pieces.push(group("div","diskMetrics",metric(tr("Размер файлов","File size"),bytes(v.total)),metric(tr("За 7 дней","7 days"),growth(v.week)),metric(tr("За 30 дней","30 days"),growth(v.month))),
                group("div","diskColumns",group("section","",el("h3","",tr("Распределение","Breakdown")),breakdown(v)),
                    group("section","",el("h3","",tr("Крупные чаты","Largest chats")),largest(v))),
                el("p","sub diskHint",tr("Указан размер содержимого до сжатия. Общая история профилей учитывается один раз.","Sizes before compression. Shared profile history is counted once.")),
                el("h2","",tr("Управление","Manage")+" · "+h.name),controls(v,h));
        }
        const old=document.activeElement,focus=box.contains(old)&&(old.dataset.host||old.dataset.storage||old.className);
        box.replaceChildren(...pieces);
        if(focus)Array.from(box.querySelectorAll("button,select")).find(x=>(x.dataset.host||x.dataset.storage||x.className)===focus)?.focus({preventScroll:true});
    }
    function request(op,drive){
        const h=hosts.find(x=>x.id===selected);
        if(!h?.view||h.working)return;
        h.working=tr("Ожидаем подтверждения…","Waiting for confirmation…");h.message="";
        send(op,{id:h.id,drive});render();
    }
    box.addEventListener("change",e=>{if(e.target.matches(".driveChoice"))request("target",e.target.value);});
    box.addEventListener("click",e=>{
        const b=e.target.closest("[data-storage]");if(!b||b.disabled)return;
        const op=b.dataset.storage;notice="";
        if(op==="scan")send("scan");
        else if(op==="pick"){selected=b.dataset.host;render();}
        else request(op);
    });
    window.addEventListener("message",({data:m})=>{
        if(m?.kind==="render"){
            const next=m.lang==="en";
            if(en!==next){
                en=next;tab.textContent=tr("Хранилище","Storage");health.textContent=tr("Диагностика","Diagnostics");
                if(!box.hidden)render();
            }
            return;
        }
        if(m?.kind!=="storage")return;
        if(m.show)return show(true);
        if(m.start){
            hosts=m.start.map(h=>({...h,loading:true}));
            if(!hosts.some(h=>h.id===selected))selected=hosts[0]?.id;
            notice="";
        }else{
            const h=hosts.find(x=>x.id===m.id);
            if(!h)notice=m.notice||m.problem||"";
            else if(m.working)h.working=tr("Операция выполняется. Дождитесь результата.","In progress. Wait for the result.");
            else{
                h.working="";h.loading=false;h.problem=m.problem;
                if(m.view)h.view=m.view;
                if(m.view?.result){
                    const r=m.view.result;
                    h.message=r.verified?(r.delta>=0?tr("Проверено. Освобождено ","Verified. Freed "):tr("Сжатие снято. Занято дополнительно ","Decompressed. Additional space "))+bytes(Math.abs(r.delta)):
                        m.op==="clean"?tr("Очищено ","Cleaned ")+bytes(r.bytes):tr("Готово. Сводка обновлена.","Done. Summary refreshed.");
                }
            }
        }
        if(!box.hidden)render();
    });
})();
