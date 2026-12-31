"use strict";
const path=require("node:path"),fs=require("node:fs"),{randomBytes}=require("node:crypto");
const {Catalog}=require("./deskCatalog");
const {Bridge}=require("../desk/connections");
const {load,save}=require("./model");
const {sameProfile,waitForProfile}=require("./deskProfile");
const {transfer,matches}=require("./moveCoordinator");
const {safeName,valid}=require("./chatProjects");
const {requireOK}=require("./moveFiles");
const reasons={
    outdated:"Фоновый процесс ещё не поддерживает перенос. Обновите Harbor на обоих ПК и дождитесь завершения старых задач.",
    unknown:"Не удалось однозначно определить компьютер. Укажите его имя из раздела «Компьютеры».",
    here:"Чат уже на этом компьютере. Откройте «Задачи», чтобы проверить расположение проекта.",
    busy:"Дождитесь завершения задачи, подтверждений и очереди сообщений.",
    locked:"Чат уже участвует в операции. Обновите список после её завершения.",
    changed:"Чат, профиль или файлы изменились. Обновите список и проверьте проект.",
    route:"Нужен доступ к каждому ПК, включая тот, где находится проект. Проверьте подключения в Harbor.",
    offline:"Связь с одним из компьютеров прервана. Проверьте состояние в разделе «Компьютеры».",
    reverse:"На новом ПК Codex настройте прямой SSH-доступ к ПК проекта в Harbor.",
    tunnel:"Не удалось подтвердить SSH и папку проекта. Проверьте обратное подключение и версии Codex и Harbor на обоих ПК.",
    project:"Сначала привяжите чат к доступному проекту через «Проекты».",
    destination:"Выберите доступный корневой каталог и допустимое имя новой папки.",
    conflict:"Для проектов нужны разные папки назначения.",
    exists:"Папка уже существует. Выберите другое имя, объединение отключено.",
    size:"Лимит копии — 1 ГиБ и 20 000 файлов. Можно перенести только Codex.",
    history:"Для переноса нужна текстовая история до 3 МиБ и 3 000 ходов.",
    sensitive:"В истории обнаружен возможный ключ доступа. Перенос остановлен.",
    link:"В проекте есть ссылка или нестандартный файл. Выберите режим без копирования.",
    files:"В копии нет подходящих файлов или обнаружен недопустимый путь.",
    verify:"Проверка истории или файлов не прошла.",
    uncertain:"Не все ответы получены. Откройте журнал в «Задачах» и проверьте оба ПК до следующего переноса."
};
const allowed=t=>!!t.project&&!t.running&&!["moving","route","waiting","working"].includes(t.state);
const text=s=>String(s||"").replaceAll("$(","（").replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g," ");
const modes=[
    {label:"Перенести Codex и проект",description:"На другом ПК появятся чат и новая рабочая копия",mode:"copy"},
    {label:"Сменить ПК Codex",description:"Проект останется на своём ПК, доступ через SSH",mode:"ssh"},
    {label:"Перенести только проект",description:"Codex остаётся на месте, меняется папка и ПК проекта",mode:"project"}
];
function preview(legs,archive){
    return legs.map(({chat,source,projectHost,files,project,target,plan,turns})=>[
        "«"+text(chat.title)+"» · "+turns+" ходов",
        "Codex   "+text(source.name)+" → "+text(target.name),
        "Проект   "+text(projectHost.name)+" · "+text(chat.project.cwd),
        plan?"Копия   "+text(files.name)+" · "+text(project.cwd):"Файлы остаются на месте",
        target!==files?"Команды и правки через SSH с "+text(target.name)+" на "+text(files.name):"Локальные команды и правки",
        plan&&[plan.files.length+" файлов",(plan.bytes/1048576).toFixed(2)+" МиБ","пропущено "+plan.excluded,
            plan.git?"Git · "+text(plan.branch||"отдельный коммит"):""].filter(Boolean).join(" · ")
    ].filter(Boolean).join("\n")).join("\n\n")+"\n\n"+
        "Продолжение получит текст переписки. В контекст войдут последние полные ходы до 64 тыс. символов. Вложения, вывод команд и аккаунты не копируются. "+
        (legs.some(v=>v.copy)?"Исходная папка сохранится. Исключаются .git, игнорируемые Git файлы, .env, зависимости и ряд служебных файлов. ":"")+
        "Проверьте, что переписку и данные можно передать на эти ПК. "+
        (archive?"После проверки исходные чаты уйдут в архив.":"Архивирование выключено. Исходные чаты останутся в списке.");
}
function journal(root){
    const folder=path.join(root,"moves");
    return {
        record(row){requireOK(valid(row.id));save(path.join(folder,row.id+".json"),row);},
        list(limit=6){
            if(!fs.existsSync(folder))return [];
            const entries=[];
            for(const name of fs.readdirSync(folder)){
                if(!name.endsWith(".json")||!valid(name.slice(0,-5)))continue;
                try{
                    const r=load(path.join(folder,name));
                    if(r&&Array.isArray(r.legs))entries.push(r);
                }catch{}
            }
            entries.sort((a,b)=>b.time-a.time);
            return [...entries.filter(r=>!["done","stopped"].includes(r.phase)),
                ...entries.filter(r=>["done","stopped"].includes(r.phase))].slice(0,limit);
        }
    };
}
async function endpoint(catalog,spec){
    const profile=spec.profile&&await waitForProfile(spec.profile);
    const bridge=new Bridge(spec);
    const check=()=>{
        catalog.assertCurrent();
        requireOK(bridge.connected&&(!spec.profile||sameProfile(profile,spec.profile())),"changed");
    };
    const close=()=>bridge.disconnect();
    const call=async p=>{
        if(!["release","restore","rollbackTarget"].includes(p.op))check();
        let reply;
        try{reply=await bridge.call("handoff/move",p,p.op==="board"?20000:105000);}
        catch(e){throw Error(e.unsupported?"outdated":"offline");}
        requireOK(reply?.value,reply?.error||"offline");
        return reply.value;
    };
    try{
        await bridge.open();
        const read=async()=>{
            const board=await call({op:"board"});
            requireOK(board.protocol===1&&board.machine&&board.user&&Array.isArray(board.rows)&&Array.isArray(board.roots),"offline");
            const feed=await bridge.call("handoff/overview",{},4500).catch(()=>null);
            check();return {...board,events:feed?.events};
        };
        return {...await read(),id:spec.id,name:spec.name,call,check,close,read};
    }catch(e){close();throw e;}
}
function boardController(vscode,context,settings,{open,completed,active},{CatalogType=Catalog,connectHost=endpoint}={}){
    const {window,workspace}=vscode;
    const root=context.globalStorageUri.fsPath,history=journal(root);
    let current,busy=false;
    const report=e=>window.showWarningMessage("Codex Harbor · "+(reasons[e.message]||"Не удалось подтвердить операцию. Проверьте версии Harbor и Codex на всех участвующих ПК."));
    async function choose(source,chat,hosts,swap){
        const pick=(list,title)=>window.showQuickPick(list,{title:"Harbor · "+title,matchOnDescription:true,matchOnDetail:true,ignoreFocusOut:true});
        const peer=t=>{
            const candidates=hosts.filter(h=>matches(h,t.project));
            requireOK(candidates.length===1,"route");return candidates[0];
        };
        async function leg(source,chat,destination){
            const projectHost=peer(chat);
            const option=await pick(swap?modes.slice(0,2):modes,"«"+text(chat.title)+"» · "+text(source.name));
            if(!option)return;
            const mode=option.mode;
            if(!destination){
                const choices=hosts.filter(h=>!matches(h,mode==="project"?projectHost:source)).map(h=>({
                    label:text(h.name),description:mode==="ssh"&&h===projectHost?"На ПК проекта · локально":
                        mode==="ssh"?"По SSH к "+text(projectHost.name):mode==="project"&&h!==source?"По SSH с "+text(source.name):"Локально",h}));
                requireOK(choices.length,"route");
                destination=(await pick(choices,"Куда перенести"))?.h;
            }
            if(!destination)return;
            const job={source,chat,destination,projectHost,mode};
            if(mode==="ssh")return job;
            const roots=destination.roots;
            requireOK(roots.length,"destination");
            job.root=roots.length===1?roots[0]:await pick(roots,"Папка проектов · "+text(destination.name));
            if(!job.root)return;
            job.name=await window.showInputBox({title:"Новая папка на "+text(destination.name),ignoreFocusOut:true,
                prompt:job.root+" · Существующие папки не изменятся",value:path.basename(chat.project.cwd),
                validateInput:name=>safeName(name)&&!/^DevSync$/i.test(name)?null:"Укажите имя папки без пути и служебных символов."});
            if(job.name)return job;
        }
        if(!swap){const single=await leg(source,chat);return single&&[single];}
        const choices=hosts.filter(h=>!matches(h,source)).flatMap(h=>h.rows.filter(allowed).map(t=>({
            label:text(t.title),description:text(h.name),detail:text(t.project.cwd),h,t})));
        requireOK(choices.length,"route");
        const other=await pick(choices,"Второй чат для обмена с "+text(source.name));
        if(!other)return;
        const first=await leg(source,chat,other.h);
        if(!first)return;
        const second=await leg(other.h,other.t,source);
        return second&&[first,second];
    }
    async function execute(jobs,live){
        const peers=new Set(jobs.flatMap(v=>[v.source,v.projectHost,v.destination]));
        let approved=false;
        const check=()=>{
            requireOK(workspace.isTrusted&&active()&&(approved||live()),"changed");
            for(const peer of peers)peer.check();
        };
        const result=await window.withProgress({location:vscode.ProgressLocation.Notification,title:"Codex Harbor",cancellable:false},progress=>
            transfer(jobs,{record:row=>history.record({...row,via:jobs[0].head?"chat":"board"}),check,archive:workspace.getConfiguration("codexHandoff").get("archiveAfterTransfer",true),
                progress:message=>progress.report({message}),
                async ask(legs,archive){
                    const yes=legs.length===2?"Поменять местами":"Перенести";
                    const copies=legs.filter(v=>v.plan),list="Список файлов";
                    for(;;){
                        const decision=await window.showWarningMessage(yes+"?",{modal:true,detail:preview(legs,archive)},
                            yes,...(copies.length?[list]:[]));
                        check();
                        if(decision!==list){approved=decision===yes;return approved;}
                        await window.showQuickPick(copies.flatMap(v=>v.plan.files.map(f=>({
                            label:text(f.name),description:text(v.files.name)+" · "+f.size+" Б"}))),
                            {title:"Файлы для копирования · Esc для возврата",placeHolder:"Поиск по путям",ignoreFocusOut:true});
                        check();
                    }
                }}));
        if(!result)return;
        try{await completed(result);}catch{void window.showWarningMessage("Перенос завершён. Откройте продолжение через «Задачи».");}
        void window.showInformationMessage("Harbor · "+result.map(r=>r.from+" → "+r.to+" · проект "+r.project+(r.archived?" · исходный чат в архиве":" · исходный чат сохранён")).join(" / "),"Открыть продолжение")
            .then(choice=>{if(choice&&active()&&workspace.isTrusted)return open({...result[0].chat,project:path.basename(result[0].path)});}).catch(report);
    }
    function show(preselect){
        if(busy)return;
        if(current&&!preselect){current.panel.reveal();void current.refresh();return;}
        const panel=context.harbor.page("tasks");
        let catalog,timer,loading=false,working=false,ended=false,hosts=[],wanted=preselect,historySize=12;
        const connected=new Map();
        const live=()=>!ended&&workspace.isTrusted&&active();
        const post=m=>{if(live())void panel.webview.postMessage(m);};
        const close=()=>{for(const h of connected.values())h.close();connected.clear();catalog?.close();catalog=undefined;};
        const publish=()=>post({type:"board",history:history.list(historySize+1).map(r=>({...r,legs:r.legs.map(
            ({fromIdentity,toIdentity,...info})=>info)})),hosts:hosts.map(h=>({
            id:h.id,name:h.name,offline:h.offline,issue:h.issue,loading:h.loading,more:h.more,
            events:h.events?.map(({id,at,kind})=>({id,at,kind})),rows:h.rows.map(t=>({
                id:t.id,title:t.title,folder:t.project?.cwd,project:t.project&&(hosts.find(p=>matches(t.project,p))?.name||t.project.name||t.project.machine),
                ssh:t.project&&!matches(t.project,h),state:t.state,percent:t.percent,task:t.task,origin:t.origin?.name,
                movable:allowed(t),active:t.running
            }))
        })),historySize});
        async function inspect(id){
            const r=history.list(historySize).find(row=>row.id===id);
            if(!r)return;
            const lookup=async (v,target)=>{
                const h=hosts.filter(h=>!h.offline&&matches(h,target?v.toIdentity:v.fromIdentity));
                const label=text(target?v.to:v.from);
                try{
                    requireOK(h.length===1);
                    const t=await h[0].call({op:"inspect",tx:v.tx,id:target?v.target:v.source,target});
                    return label+" · "+(t.archived?"в архиве":"вне архива")+" · "+t.id;
                }catch{return label+" · нет подтверждения";}
            };
            const lines=[];
            for(const v of r.legs)lines.push("Исходный чат   "+await lookup(v,false)+"\nПродолжение   "+await lookup(v,true));
            if(live())await window.showInformationMessage("Проверка чатов в Codex",{modal:true,detail:lines.join("\n\n")+
                "\n\nПроверено только наличие чатов и состояние архива. Проверьте последние сообщения и файлы перед продолжением."});
        }
        async function action(m){
            if(!live()||working||busy||!panel.visible)return;
            if(m?.type==="refresh"){if(!loading){close();await refresh();}return;}
            if(m?.type==="history"){historySize+=24;publish();return;}
            if(m?.type==="continuation"){
                const row=history.list(historySize).find(r=>r.id===m.id&&r.phase==="done");
                const leg=row?.legs.find(l=>l.target===m.target&&!l.rolledBack);
                const peers=leg&&[...connected.values()].filter(h=>matches(h,leg.toIdentity));
                const chat=peers?.length===1&&peers[0].rows.find(t=>t.id===leg.target);
                if(!chat)throw Error("changed");
                return action({type:"open",host:peers[0].id,id:leg.target});
            }
            if(m?.type==="inspect"){
                working=true;
                try{await inspect(m.id);}finally{working=false;if(!live())close();}
                return;
            }
            if(!["open","move","swap"].includes(m?.type))return;
            const h=connected.get(m.host),t=h?.rows.find(r=>r.id===m.id);
            if(!t)return;
            working=busy=true;post({type:"busy",value:true});
            try{
                h.check();
                if(m.type==="open")return await open({...t,host:h.id,project:path.basename(t.project?.cwd||t.cwd)});
                requireOK(allowed(t),"busy");
                const jobs=await choose(h,t,[...connected.values()],m.type==="swap");
                if(!jobs||!live())return;
                await execute(jobs,()=>live()&&panel.visible);
            }catch(e){report(e);}
            finally{working=busy=false;post({type:"busy",value:false});if(!live())close();else void refresh();}
        }
        async function refresh(){
            if(working||loading||!live())return;
            if(!panel.visible){close();return;}
            loading=true;
            try{
                catalog??=new CatalogType(root,settings);
                catalog.assertCurrent();
                hosts=catalog.devices.map(s=>connected.get(s.id)||{id:s.id,name:s.name,loading:true,rows:[]});
                publish();
                await Promise.all(catalog.devices.map(async (spec,index)=>{
                    let h=connected.get(spec.id);
                    try{
                        if(h){
                            const board=await h.read();
                            requireOK(matches(h,board),"changed");h.rows=board.rows;h.more=board.more;h.events=board.events;
                        }else h=await connectHost(catalog,spec);
                        if(!live()&&!working){h.close();throw Error("offline");}
                        connected.set(h.id,h);hosts[index]=h;
                    }catch(e){
                        h?.close();connected.delete(spec.id);hosts[index]={id:spec.id,name:spec.name,offline:true,rows:[],
                            issue:e.message==="outdated"?reasons.outdated:undefined};
                    }
                    if(live())publish();
                }));
                if(!live())return;
                publish();
                if(wanted){
                    const found=hosts.filter(h=>h.rows.some(r=>r.id===wanted));
                    const id=wanted;wanted=undefined;
                    if(found.length===1)queueMicrotask(()=>void action({type:"move",host:found[0].id,id}));
                    else post({type:"notice",text:"Не удалось однозначно определить вкладку. Выберите нужный чат в списке."});
                }
            }catch{close();post({type:"notice",text:"Проверьте подключение компьютеров в «Настройке» и обновите список."});}
            finally{loading=false;}
        }
        const state=current={panel,refresh};
        panel.onDidDispose(()=>{ended=true;clearInterval(timer);if(current===state)current=undefined;if(!working)close();});
        panel.webview.onDidReceiveMessage(m=>void action(m).catch(report));
        timer=setInterval(()=>void refresh(),8000);
        const asset=ext=>fs.readFileSync(path.join(__dirname,"../ui/tasks."+ext),"utf8");
        panel.webview.html=asset("html").replaceAll("@nonce@",randomBytes(18).toString("base64"))
            .replace("@css@",()=>asset("css")).replace("@js@",()=>asset("js"));
    }
    // Only the window that submitted the native turn receives its intent.
    // Re-read the devices after completion. No folder, host or command from
    // the message itself is ever used to start a connection or a copy.
    show.busy=()=>busy;
    show.afterReply=async request=>{
        if(!active()||!workspace.isTrusted)return;
        if(busy)return report(Error("busy"));
        busy=true;
        const connections=[];
        let catalog;
        try{
            catalog=new CatalogType(root,settings);
            requireOK(catalog.dir===request.dir,"changed");
            requireOK(request.source!==request.target,"here");
            const connect=async id=>{
                const spec=catalog.devices.find(s=>s.id===id);
                requireOK(spec,"unknown");
                const h=await connectHost(catalog,spec);
                connections.push(h);
                return h;
            };
            const source=await connect(request.source);
            const chat=source.rows.find(r=>r.id===request.id);
            requireOK(chat?.project,"project");
            const destination=await connect(request.target);
            if(!connections.some(h=>matches(h,chat.project))){
                for(const spec of catalog.devices){
                    if(connections.some(h=>h.id===spec.id))continue;
                    if(matches(await connect(spec.id),chat.project))break;
                }
            }
            const job=phraseJob(request,connections);
            if(job.copyRoot){
                job.root=destination.roots.length===1?destination.roots[0]:await window.showQuickPick(destination.roots,
                    {title:"Папка проектов · "+text(destination.name),ignoreFocusOut:true});
                if(!job.root)return;
            }
            await execute([job],()=>active()&&workspace.isTrusted);
        }catch(e){void report(e);}
        finally{
            for(const h of connections)h.close();
            catalog?.close();
            busy=false;
            if(current)void current.refresh();
        }
    };
    return show;
}
function phraseJob(request,hosts){
    const source=hosts.find(h=>h.id===request.source),destination=hosts.find(h=>h.id===request.target);
    requireOK(source&&destination&&request.head,"unknown");
    requireOK(!matches(source,destination),"here");
    const chat=source.rows.find(t=>t.id===request.id);
    requireOK(chat?.project,"project");
    requireOK(allowed(chat),"busy");
    const peers=hosts.filter(h=>matches(h,chat.project));
    requireOK(peers.length===1,"route");
    const job={chat,source,destination,projectHost:peers[0],head:request.head};
    if(destination===job.projectHost)return {...job,mode:"ssh"};
    const name=path.win32.basename(chat.project.cwd);
    requireOK(destination.roots?.length&&safeName(name)&&!/^DevSync$/i.test(name),"destination");
    return {...job,mode:"copy",copyRoot:true,name};
}
module.exports={boardController,journal,preview,endpoint,phraseJob};
