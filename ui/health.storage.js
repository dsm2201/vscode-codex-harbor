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
    const severity=(d,goal=0)=>pct(d)<10?"critical":pct(d)<15||d.free<goal?"warning":"healthy";
    const growth=n=>!Number.isFinite(n)?"—":(n>0?"+":"")+bytes(n);
    const gi=1024**3;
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
            b.classList.add(severity(d,v.goal));
            b.append(group("div","diskValue",el("b","",bytes(d.free)),muted(tr("свободно","free"))),
                bar(d),line(muted(tr("Всего ","Total ")+bytes(d.total)),el("span","diskStatus",percent(d))));
        }
        return b;
    }
    const labels={
        active:["Активные чаты","Active chats"],archive:["Архивы","Archives"],codex:["Другие данные Codex","Other Codex data"],
        extensions:["Расширения VS Code","VS Code extensions"],packages:["Установочные пакеты","Installers"],
        staging:["Подготовка плагинов Codex · только замер","Codex plugin staging · monitor only"],
        web:["Данные веб-приложений · только замер","Web app data · monitor only"],editor:["Остальное в VS Code","Other VS Code data"]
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
    function reserve(v,h){
        const d=v.drives.find(x=>x.drive===v.system);
        if(!d)return;
        const deficit=Math.max(0,v.goal-d.free),tone=severity(d,v.goal);
        const name=!v.goal?tr("Цель отключена","Target off"):deficit?
            tr("До цели осталось освободить ","Still needed ")+bytes(deficit):tr("Запас достигнут","Target reached");
        const title=group("div","",el("h3","diskStatus",name),muted(
            v.goal?tr("Свободно ","Free ")+bytes(d.free)+tr(" из "," of ")+bytes(v.goal):tr("Действуют пороги 15% и 10%.","15% and 10% alerts remain active.")));
        const input=el("input","goalInput");
        input.type="number";input.min="0";input.max=String(Math.floor(d.total/gi));input.step="1";input.required=true;
        input.value=h.gib??String(v.goal/gi);
        const label=group("label","goalLabel",muted(tr("Цель, ГиБ","Target, GiB")),input);
        const save=btn("goal",tr("Сохранить","Save"));
        const sync=()=>{save.disabled=!!h.working||!input.checkValidity()||input.valueAsNumber*gi===v.goal;};
        input.oninput=()=>{h.gib=input.value;sync();};input.disabled=!!h.working;sync();
        const section=group("section","reserve "+tone,line(title,group("div","buttons",label,save)));
        if(v.goal){
            const progress=el("progress","volume");
            progress.max=v.goal;progress.value=Math.min(d.free,v.goal);
            progress.setAttribute("aria-label",tr("Запас свободного места","Free space target"));
            section.append(progress);
        }
        section.append(muted(tr("0 отключает цель только на этом ПК. Проверка места каждые 10 минут.",
            "Set 0 to disable this PC’s target. Free space is checked every 10 minutes.")));
        return section;
    }
    const places={local:"AppData · Local",roaming:"AppData · Roaming",programs:"Program Files",x86:"Program Files (x86)",
        userApps:"Local · Programs"};
    function review(v,h){
        const s=v.survey,rows=s.rows||[],drive=v.drives.find(d=>d.drive===v.system);
        const area=group("section","review");
        const recalc=btn("survey",tr("Пересчитать папки","Measure folders"));
        const when=s.at?new Date(s.at).toLocaleString(en?"en-US":"ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):"—";
        area.append(line(el("h2","",tr("Папки и программы","Folders and apps")+" · "+v.system),line(muted(when),recalc)));
        const nav=group("div","reviewTabs");
        const section=h.section||"advice";
        for(const [id,title] of [["advice",tr("Рекомендации","Suggestions")],["trend",tr("Размер и рост","Size and growth")],
            ["installed",tr("Программы","Apps")],["guard",tr("Защита","Protection")]]){
            const b=btn("section",title);b.dataset.section=id;
            b.setAttribute("aria-pressed",String(section===id));nav.append(b);
        }
        area.append(nav);
        if(s.partial)area.append(el("p","storageNote issue",tr("Замер неполный. Часть папок недоступна или проверка достигла лимита.",
            "Partial results. Some folders were unavailable or the scan reached its limit.")));
        const note=t=>el("p","sub diskHint",t);
        if(section==="advice"){
            const caches=rows.filter(r=>r.cache>0&&!r.incomplete&&["browser","pip","npm"].includes(r.kind));
            const installers=v.installerMove?.source===v.system?v.cleanable:0;
            const estimate=caches.reduce((a,r)=>a+r.cache,installers);
            const left=Math.max(0,v.goal-(drive?.free||0)-estimate);
            const metrics=group("div","diskMetrics",metric(tr("Кэши для проверки","Review caches"),bytes(estimate-installers)),
                metric(tr("Доступно для очистки в Harbor","Clean in Harbor"),bytes(installers)),
                v.goal&&metric(tr("До цели после очистки, оценка","Estimated shortfall after cleanup"),bytes(left)));
            area.append(metrics,note(tr("Размер файлов до сжатия. Кэши могут вырасти снова. Размер программ и копий для возврата в расчёт не входит.",
                "Logical sizes. Caches may grow again. Apps and rollback copies are excluded from this estimate.")));
            for(const r of caches.sort((a,b)=>b.cache-a.cache)){
                const title=r.kind==="browser"?({Google:"Chrome",Perplexity:"Comet"})[r.label]||r.label:r.kind==="pip"?"pip":"npm";
                const hint=r.kind==="browser"?tr("В браузере выберите только картинки и файлы в кэше. Сохраните cookies и данные сайтов.",
                    "Clear only cached images and files in the browser. Keep cookies and site data."):
                    r.kind==="pip"?tr("Проверьте кэш через pip cache info. После очистки пакеты потребуется скачать заново.",
                        "Review with pip cache info. Cleared packages will need to be downloaded again."):
                    tr("Проверьте кэш через npm cache verify. Установленные инструменты остаются в отдельной папке.",
                        "Check the cache with npm cache verify. Installed tools are in a different folder.");
                area.append(operation(title,hint,el("strong","amount",bytes(r.cache))));
            }
            if(!estimate)area.append(note(tr("Доступных кэшей и старых пакетов в замере нет.","No eligible caches or old packages in this sample.")));
            if(installers)area.append(note(tr("Установочные пакеты можно проверить в разделе «Управление» ниже.","Review old installers under Manage below.")));
            area.append(operation(tr("Временные файлы Windows","Windows temporary files"),
                tr("Проверьте список на выбранном ПК. Сохраните «Загрузки» и личные файлы.","Review the list on the selected PC. Keep Downloads and personal files."),
                h.local&&btn("windowsStorage",tr("Память Windows","Windows Storage"))));
        }else if(section==="guard"){
            area.append(operation(tr("Защищённые данные","Protected data"),
                tr("Проекты, базы, профили, навыки, установленные расширения, браузерные сеансы и системные файлы исключены из очистки и переноса.",
                    "Projects, databases, profiles, skills, installed extensions, browser sessions and system files are excluded from cleanup and moves.")),
                operation(tr("Разрешённые действия","Allowed actions"),
                    tr("Harbor может очищать только проверенные загрузки расширений старше 7 дней. Перенос истории и перенос пакетов выполняются отдельно с копией, сверкой SHA-256 и возвратом.",
                        "Only verified extension downloads over 7 days old qualify for cleanup. History and installer moves have separate backups, SHA-256 checks and rollback.")),
                note(tr("В истории замеров остаются даты, размеры и обезличенные ключи папок. Ссылки на другие каталоги пропускаются.",
                    "Sample history stores dates, sizes and opaque folder keys. Directory links are skipped.")));
        }else{
            const apps=section==="installed";
            let list=rows.filter(r=>!apps||["programs","x86","userApps"].includes(r.scope));
            if(apps){
                area.append(operation(tr("Перенос приложений","Moving apps"),
                    tr("Откройте «Приложения» в Windows на выбранном ПК. Если есть «Переместить», выберите другой диск. Для игр проверьте настройки библиотеки. Вручную папки программ не переносите.",
                        "Open Apps in Windows on the selected PC. Use Move if available. For games, check the library settings. Avoid moving program folders by hand."),
                    h.local&&btn("apps",tr("Приложения Windows","Windows Apps"))),
                    note(tr("Размеры папок включают файлы программ и их данные. Возможность переноса определяет установщик или Windows.",
                        "Folder sizes include app files and data. Windows or the installer determines whether an app can move.")));
            }else{
                if(v.spaceChanges)area.append(note(tr("Как изменился свободный объём на диске","Change in free disk space")),
                    group("div","diskMetrics",metric(tr("За сутки","1 day"),growth(v.spaceChanges[0])),
                        metric(tr("За 7 дней","7 days"),growth(v.spaceChanges[1])),metric(tr("За 30 дней","30 days"),growth(v.spaceChanges[2]))));
                for(const [k,size] of Object.entries(v.groups)){
                    if(!Object.hasOwn(labels,k)||!size)continue;
                    if((["archive","active"].includes(k)&&v.source!==v.system)||(k==="packages"&&v.installerMove?.source!==v.system))continue;
                    list.push({label:tr(...labels[k]),scope:"code",size,growth:v.changes?.[k]||[null,null,null]});
                }
            }
            const sort=el("select","driveChoice folderSort");
            sort.setAttribute("aria-label",tr("Сортировка папок","Sort folders"));
            [tr("По размеру","Largest"),tr("Рост за сутки","Daily growth"),tr("За 7 дней","7 days"),tr("За 30 дней","30 days")]
                .forEach((label,i)=>sort.add(new Option(label,String(i-1))));
            const period=h.period??-1;sort.value=String(period);
            const score=r=>period<0?r.size:r.growth[period]??-Infinity;
            list.sort((a,b)=>score(b)-score(a)||b.size-a.size);
            area.append(line(muted(tr("Крупные папки и лидеры роста","Large and fast-growing folders")),sort));
            const data=group("div","surveyRows");
            for(const r of list){
                const place=r.scope==="home"?tr("Профиль","Profile"):r.scope==="code"?"Codex · VS Code":places[r.scope];
                const label=r.incomplete?tr("частично","partial"):r.kind==="app"?tr("проверить в Windows","check Windows"):
                    r.cache?tr("есть кэш","cache detected"):tr("только просмотр","view only");
                const meta=el("small","sub",[place,label].filter(Boolean).join(" · "));
                const change=r.growth[period<0?0:period];
                data.append(group("div","surveyItem",group("div","",el("b","",r.label),meta),
                    el("span","amount",bytes(r.size)),el("span","amount "+(change>0?"gain":"sub"),growth(change))));
            }
            area.append(data,note((period<0?tr("Справа изменение за сутки. ","Right column shows daily change. "):"")+
                tr("Прочерк означает, что сравнимого замера пока нет. Показаны выбранные папки, без системных каталогов Windows.",
                    "A dash means no comparable sample yet. Covers selected folders and excludes Windows system directories.")));
        }
        if(h.working)for(const e of area.querySelectorAll("button,select"))e.disabled=true;
        return area;
    }
    function controls(v,h){
        const area=group("section","diskActions");
        const target=v.target;
        if(!v.phase||!v.installerMove?.phase){
            const choice=el("select","driveChoice");
            choice.setAttribute("aria-label",tr("Диск для копий и переноса","Backup and destination drive"));
            if(!target)choice.add(new Option(tr("Выберите диск","Choose a drive"),""));
            for(const drive of v.choices){
                const d=v.drives.find(x=>x.drive===drive);
                choice.add(new Option(drive+" · "+bytes(d.free)+tr(" свободно"," free"),drive));
            }
            choice.value=target;
            const disk=v.drives.find(d=>d.drive===target);
            const same=disk&&Number.isInteger(disk.physical)&&v.drives.filter(d=>d.physical===disk.physical).map(d=>d.drive);
            const info=same?.length>1?tr("Один физический диск у разделов ","Same physical disk for ")+same.join(", ")+". ":"";
            area.append(operation(tr("Диск для копий и переноса","Backup and destination"),
                v.choices.length?info+tr("Только для новых операций. Смена диска не переносит файлы.","For new operations only. Selecting a drive does not move files."):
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
        if(v.packageReason||v.lastClean?.failed)area.append(el("p","storageNote issue",v.packageReason||
            tr("Предыдущая очистка пакетов не завершилась. Проверьте доступ.","The last installer cleanup did not complete. Check access.")));
        area.append(operation(tr("Очистка пакетов","Installer cleanup"),
            tr("Только скачанные пакеты расширений старше 7 дней. Доступно ","Downloaded extension installers older than 7 days only. Available ")+bytes(v.cleanable)+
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
        const viewing=w?.clients>0&&!w.editor&&!w.tray;
        const remoteHint=viewing&&mounted&&!v.released&&!h.local?tr(
            "Сетевые подключения используют общую рабочую историю. Для удаления проверенного дубликата их можно оставить. Для возврата нужно отключиться.",
            "Remote connections use the live history. They can stay open when removing the verified duplicate. Disconnect before rollback."):"";
        const history=operation(tr("История на ","History on ")+v.source,remoteHint?status+pending+". "+remoteHint:state+status+desc,
            !h.local&&!v.phase&&target&&!v.unavailable&&btn("move",tr("Перенести на ","Move to ")+target),
            !h.local&&mounted&&!v.released&&!v.unavailable&&btn("finalize",tr("Освободить место","Release space")),
            !h.local&&v.phase&&btn("rollback",tr("Вернуть на ","Return to ")+v.system));
        area.append(history);
        const p=v.installerMove;
        if(p){
            const pending=p.phase==="mounted"&&!p.released;
            const status=pending?tr("Копия на исходном диске ","Original copy ")+bytes(p.parked)+". ":
                !p.phase&&!p.movable?tr("Нет подходящей папки с проверенными пакетами. ","No eligible folder of verified packages. "):"";
            const block=operation(tr("Пакеты VS Code на ","VS Code installers on ")+p.source,
                status+tr("Только скачанные установщики. Установленные расширения и профили останутся на месте. ",
                    "Only downloaded installers. Installed extensions and profiles stay in place. ")+desc,
                !h.local&&target&&p.movable&&btn("movePackages",tr("Перенести пакеты на ","Move packages to ")+target),
                !h.local&&pending&&!v.packageIssue&&btn("finalizePackages",tr("Убрать старую копию пакетов","Release installer copy")),
                !h.local&&p.phase&&btn("rollbackPackages",tr("Вернуть пакеты на ","Return packages to ")+v.system));
            area.append(block);
            if(w?.count)for(const b of block.querySelectorAll("button"))b.disabled=true;
        }
        if(h.working)for(const n of area.querySelectorAll("button,select"))n.disabled=true;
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
            if(v.survey)pieces.push(reserve(v,h),review(v,h));
            pieces.push(el("h2","",h.name+tr(" · Codex и VS Code"," · Codex and VS Code")));
            if(v.reason||v.partial)pieces.push(el("p","storageNote issue",v.reason||tr("Часть файлов недоступна. Объём может быть неполным.","Some files could not be measured.")));
            pieces.push(group("div","diskMetrics",metric(tr("Размер файлов","File size"),bytes(v.total)),metric(tr("За сутки","1 day"),growth(v.daily)),metric(tr("За 7 дней","7 days"),growth(v.week)),metric(tr("За 30 дней","30 days"),growth(v.month))),
                group("div","diskColumns",group("section","",el("h3","",tr("Распределение","Breakdown")),breakdown(v)),
                    group("section","",el("h3","",tr("Крупные чаты","Largest chats")),largest(v))),
                el("p","sub diskHint",tr("Указан размер содержимого до сжатия. Общая история профилей учитывается один раз.","Sizes before compression. Shared profile history is counted once.")),
                el("h2","",tr("Управление","Manage")+" · "+h.name),controls(v,h));
        }
        const identify=e=>e.dataset.host||e.dataset.section||e.dataset.storage||e.className;
        const old=document.activeElement,focus=box.contains(old)&&identify(old);
        box.replaceChildren(...pieces);
        if(focus)Array.from(box.querySelectorAll("button,select,input")).find(x=>identify(x)===focus)?.focus({preventScroll:true});
    }
    function request(op,drive){
        const h=hosts.find(x=>x.id===selected);
        if(!h?.view||h.working)return;
        h.working=tr("Ожидаем подтверждения…","Waiting for confirmation…");h.message="";
        send(op,{id:h.id,drive,...(op==="goal"?{gib:box.querySelector(".goalInput").valueAsNumber}:{})});render();
    }
    box.addEventListener("change",e=>{
        const h=hosts.find(x=>x.id===selected);
        if(e.target.matches(".folderSort")){h.period=Number(e.target.value);render();}
        else if(e.target.matches(".driveChoice"))request("target",e.target.value);
    });
    box.addEventListener("click",e=>{
        const b=e.target.closest("[data-storage]");if(!b||b.disabled)return;
        const op=b.dataset.storage;notice="";
        if(op==="scan")send("scan");
        else if(op==="pick"){selected=b.dataset.host;render();}
        else if(op==="section"){hosts.find(x=>x.id===selected).section=b.dataset.section;render();}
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
                if(m.notice)notice=m.notice;
                if(m.view){
                    h.view=m.view;
                    if(m.op==="goal")delete h.gib;
                }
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
