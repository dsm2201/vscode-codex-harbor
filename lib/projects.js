"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFile}=require("node:child_process");
const {base}=require("./snapshots"),{load}=require("./model");
function copies(root=base()){
    const out=[];
    if(!fs.existsSync(root))return out;
    for(const id of fs.readdirSync(root)){
        if(!/^[a-z0-9][a-z0-9_-]{0,50}$/.test(id))continue;
        try{
            const dir=path.join(root,id);
            const c=load(path.join(dir,"copy.json"),null),s=c||load(path.join(dir,"state.json"),null);
            if(!s||!/^[a-f0-9]{40}$/.test(s.commit))continue;
            const replicas=load(path.join(dir,"replicas.json"),{});
            const status=c?"Копия с другого ПК":s.issue?"Нужна проверка · "+s.issue:
                s.commit===s.confirmed?"GitHub подтвердил":"Ожидает отправки";
            const mirrors=Object.entries(replicas).map(([h,v])=>h+(v.commit===s.commit?" ✓":" …")).join(", ");
            out.push({id,label:"$(repo) "+id,description:s.commit.slice(0,8)+" · "+status,
                detail:new Date(s.saved).toLocaleString("ru-RU")+" · "+s.files+" файлов"+(mirrors?" · "+mirrors:"")});
        }catch{}
    }
    return out;
}
function restore(id){
    const node=path.join(process.env.ProgramFiles,"nodejs","node.exe");
    return new Promise((ok,fail)=>{
        const env={...process.env};delete env.NODE_OPTIONS;delete env.NODE_PATH;
        execFile(node,[path.join(__dirname,"replicas.js"),"restore",id],{env,windowsHide:true,timeout:85000},(error,text)=>{
            const folder=text.trim();
            if(error||path.dirname(folder)!==path.join(base(),"Restored")||!fs.existsSync(path.join(folder,".git")))
                return fail(Error("Проверка копии не прошла. Исходный проект сохранён."));
            ok(folder);
        });
    });
}
function grouped(rows){
    const map=new Map();
    for(const h of rows)for(const t of h.data){
        if(!t.cwd)continue;
        const key=h.id+"|"+path.win32.normalize(t.cwd).toLowerCase();
        if(!map.has(key))map.set(key,{h,key,label:"$(folder) "+(path.win32.basename(t.cwd)||t.cwd),detail:t.cwd,chats:[]});
        map.get(key).chats.push(t);
    }
    return [...map.values()].map(g=>({...g,description:g.h.name+" · чатов "+g.chats.length}));
}
function projects(vscode,context,{state,open,project,report}){
    const {window,commands}=vscode;
    const queue=()=>context.workspaceState.get("desk.checks",[]);
    const save=v=>context.workspaceState.update("desk.checks",v);
    let running=false,closed=false;
    // Only read-only connectivity and folder checks run unattended.
    // The operator retains the decision to interact with hardware.
    async function check(){
        if(!state||running||closed||!vscode.workspace.isTrusted)return;
        const {catalog,rows,sessions}=state();
        const job=queue().find(j=>!j.ready&&(!j.retryAt||Date.now()>j.retryAt)&&
            rows.some(h=>h.id===j.host&&sessions.view(h).tone==="good"));
        if(!job||!catalog)return;
        running=true;
        let ready=false;
        try{
            const h=rows.find(h=>h.id===job.host);
            await catalog.read(h.spec,async call=>{
                const {thread:t}=await call("thread/read",{threadId:job.thread,includeTurns:false});
                if(t?.id!==job.thread||!require("./deskActivity").sameFolder(t.cwd,job.cwd))throw Error("project");
            });
            ready=true;
        }catch{}finally{running=false;}
        if(closed||!queue().some(j=>j.id===job.id)||catalog!==state().catalog)return;
        await save(queue().map(j=>j.id!==job.id?j:{...j,ready,retryAt:Date.now()+60000}));
        if(ready){
            const r=await window.showInformationMessage("Handoff · "+job.machine+" на связи, папка проверена. Осталось проверить "+job.label,"К задаче");
            if(r&&!closed)await open(job.host,job.thread,job.cwd);
        }
    }
    if(state){
        const timer=setInterval(()=>check().catch(()=>{}),12000);timer.unref();
        context.subscriptions.push({dispose(){closed=true;clearInterval(timer);}});
    }
    return async function show(){
        const rows=state?.().rows||[],sep=label=>({label,kind:vscode.QuickPickItemKind.Separator});
        const list=[sep("Копии на этом ПК"),...copies(),
            {label:"$(repo-create) Включить автосохранение проекта в GitHub",action:"onboard"},
            {label:"$(settings-gear) Приостановить или возобновить автосохранение",action:"toggle"},sep("Окна"),
            {label:"$(multiple-windows) Три окна · VS Code и два RDP",action:"windows"}];
        if(project)list.unshift(sep("Проект чата"),
            {label:"$(new-folder) Новый чат проекта",description:"Выбрать ПК и папку или создать проект в it",project:"new"},
            {label:"$(link) Привязать открытый чат к проекту",description:"На том же ПК, с сохранением истории",project:"bind"});
        if(state){
            list.push(sep("Проверки"),...queue().map(j=>({label:(j.ready?"$(pass) ":"$(clock) ")+j.label,
                detail:j.machine+" · "+(j.ready?"ПК и папка были доступны. Проверь результат вручную":"Ждём ПК и папку проекта"),job:j})),
                sep("Проекты из последних чатов"),...grouped(rows));
        }else list.push({label:"$(layout) Все проекты в Desk",action:"desktop"});
        const selected=await window.showQuickPick(list,{title:"Handoff · проекты и восстановление",matchOnDescription:true,matchOnDetail:true});
        if(!selected||closed||!vscode.workspace.isTrusted)return;
        if(selected.project)return project(selected.project);
        if(["onboard","toggle"].includes(selected.action))return require("./onboard")[selected.action](vscode);
        if(selected.action)return commands.executeCommand("codexHandoff."+selected.action);
        if(selected.job){
            const j=selected.job;
            const v=await window.showQuickPick(["Открыть задачу","Убрать из списка"],{title:j.label});
            if(v==="Открыть задачу")return open(j.host,j.thread,j.cwd);
            if(v)return save(queue().filter(i=>i.id!==j.id));
        }else if(selected.chats){
            const t=await window.showQuickPick(selected.chats.map(t=>({label:t.title,t})),{title:selected.detail});
            if(!t)return;
            const v=await window.showQuickPick(["Открыть в активной колонке","Отложить проверку до подключения"],{title:t.label});
            if(!v)return;
            if(v.startsWith("Открыть"))return open(t.t.host,t.t.id,t.t.cwd);
            const label=await window.showInputBox({title:"Что проверить на "+selected.h.name+"?",prompt:"Например, Bluetooth на ноутбуке. Подключение и папку проверим автоматически."});
            if(label?.trim()){
                const j={id:require("node:crypto").randomUUID(),label:label.trim().replace(/\$\(/g,"(").slice(0,130),
                    thread:t.t.id,host:t.t.host,cwd:t.t.cwd,machine:selected.h.name};
                await save([...queue(),j]);void check().catch(report);
            }
        }else if(selected.id){
            const decision=await window.showQuickPick(["Открыть независимую копию в новом окне","Показать папку резервных копий"],{title:selected.description});
            if(!decision)return;
            if(decision.startsWith("Показать"))return vscode.env.openExternal(vscode.Uri.file(path.join(base(),selected.id)));
            const folder=await window.withProgress({location:vscode.ProgressLocation.Notification,title:"Проверяю Git и создаю отдельную ветку"},()=>restore(selected.id));
            return commands.executeCommand("vscode.openFolder",vscode.Uri.file(folder),{forceNewWindow:true});
        }
    };
}
module.exports={projects,copies,grouped};
