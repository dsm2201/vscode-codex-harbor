"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFile,spawn}=require("node:child_process");
const {randomUUID,createHash}=require("node:crypto");
const {load,save}=require("./model");
const {same,safeFile}=require("./skillRoutes");
const {newer,registered}=require("./ownerUpgrade");
const {menu:proxyItem,command:proxyCommand}=require("./mobileProxy");
const version=require("../package.json").version;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const dir=root=>path.join(root,"mobile");
const file=(root,name)=>path.join(dir(root),name);
const edition=(root,v)=>file(root,"dsm2201.codex-handoff-"+v);
const tray=(root,v=version)=>path.join(edition(root,v),"assets","HarborTray.exe");
const token=s=>createHash("sha256").update(s).digest("hex");
function read(root,name){
    const p=file(root,name);
    try{return safeFile(p,131072)?load(p):null;}catch{return null;}
}
function config(root){
    if(fs.existsSync(file(root,"stopped")))return;
    const c=read(root,"background.json");
    if(c?.format===1&&typeof c.id==="string"&&/^[a-f0-9-]{36}$/.test(c.id)&&
       typeof c.scope==="string"&&/^[a-f0-9]{64}$/.test(c.scope)&&
       /^https:\/\/[a-z0-9.-]+\.ts\.net:18443$/i.test(c.origin)&&
       /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(c.version)&&
       (c.profile===null||typeof c.profile==="string"&&c.profile&&c.profile.length<128))return c;
}
function state(root,c=config(root)){
    const r=read(root,"running.json");
    if(c&&r?.id===c.id&&r.at<=Date.now()+1000&&Date.now()-r.at<16000)return r.online?"online":"waiting";
    return c?"offline":"off";
}
function pinned(store,id){
    const accounts=load(path.join(store,"accounts.json"),null)?.accounts;
    if(!Array.isArray(accounts)||typeof id!=="string"||!id)return;
    const rows=accounts.filter(a=>a?.id===id);
    const p=rows[0];
    if(rows.length!==1||p.enabled===false||p.importStatus==="needsLogin"||typeof p.codexHome!=="string"||
        !path.isAbsolute(p.codexHome)||!fs.existsSync(p.codexHome))return;
    return {id,home:p.codexHome,email:typeof p.email==="string"?p.email.trim().toLowerCase():""};
}
function install(root,source,v=version){
    if(!newer(v,"0.0.0")||require("./ownerUpgrade").version(path.join(source,"lib"))!==v)
        throw Error("Проверьте версию фонового режима Harbor.");
    const target=edition(root,v);
    fs.mkdirSync(dir(root),{recursive:true});
    if(!same(dir(root),fs.realpathSync.native(dir(root))))throw Error("Проверьте папку мобильного доступа.");
    require("./mobileSnapshot").stage(source,target);
}
// Reading the full edition on a slow disk must not block a live voice call
// or the VS Code extension host. Coalesce concurrent checks in this process.
const preparations=new Map();
function prepareEdition(root,source,v=version){
    const key=JSON.stringify([root,source,v]);
    if(preparations.has(key))return preparations.get(key);
    const task=new Promise((resolve,reject)=>{
        const {Worker}=require("node:worker_threads");
        const worker=new Worker(__filename,{workerData:{root,source,v},execArgv:[]});
        let ok=false;
        worker.once("message",result=>{ok=result===true;});
        worker.once("error",()=>{ok=false;});
        worker.once("exit",code=>{
            if(ok&&code===0)resolve();
            else reject(Error("Проверьте файлы фонового режима Harbor."));
        });
    }).finally(()=>preparations.delete(key));
    preparations.set(key,task);
    return task;
}
if(require.main===module){
    const {parentPort,workerData}=require("node:worker_threads");
    if(parentPort){
        install(workerData.root,workerData.source,workerData.v);
        parentPort.postMessage(true);
    }
}
function helper(exe,mode,arg){
    return new Promise((ok,fail)=>{
        const approve=mode==="approve";
        const proc=execFile(exe,approve?[mode,arg]:[mode],{windowsHide:!approve,timeout:approve?60000:10000,
            maxBuffer:262144,encoding:"utf8"},(err,output)=>{
            if(err)fail(Error("Проверьте доступ Windows к настройкам фонового режима."));
            else ok(output.trim());
        });
        proc.stdin.on("error",()=>{});
        proc.stdin.end(approve?"":arg||"");
    });
}
class Vault{
    constructor(root,exe){this.root=root;this.exe=exe;}
    path(key){
        const id=/^harbor\.webPush\.([a-f0-9]{24})$/.exec(key)?.[1];
        if(!id)throw Error("Некорректный ключ устройства.");
        return file(this.root,"push-"+id+".dat");
    }
    async store(key,data){
        const sealed=await helper(this.exe,"seal",Buffer.from(JSON.stringify({key,data})).toString("base64"));
        if(!sealed)throw Error("Не удалось сохранить подписку.");
        save(this.path(key),sealed);
    }
    async get(key){
        const name=this.path(key);
        if(!safeFile(name,131072))return;
        const text=await helper(this.exe,"open",load(name));
        const obj=JSON.parse(Buffer.from(text,"base64").toString("utf8"));
        if(obj.key!==key)throw Error("Проверьте привязку устройства.");
        return obj.data;
    }
    delete(key){fs.rmSync(this.path(key),{force:true});}
}
function recordWatches(root,c,watches){
    save(file(root,"watches.json"),{scope:c.scope,items:[...watches].slice(0,16)});
}
function loadWatches(root,c,push,trust){
    const data=read(root,"watches.json");
    if(c.scope!==data?.scope||!Array.isArray(data.items))return;
    for(const row of data.items){
        if(!Array.isArray(row)||!Array.isArray(row[1])||trust.read(row[0])?.scope!==c.scope)continue;
        for(const [i,t] of row[1].slice(0,3).entries())if(t&&typeof t.threadId==="string"&&t.threadId.length<=128&&typeof t.host==="string")
            push.watch(row[0],i,t.host,t.threadId);
    }
}
function start(root,args=[],v=version){
    const p=spawn(tray(root,v),args,{windowsHide:true,detached:true,stdio:"ignore",cwd:dir(root)});
    p.on("error",()=>{});p.unref();
    return p;
}
function session(m){
    if(!m.enabled||m.mode!=="trusted"||!m.current()||!m.paired().length)return;
    const local=[...m.desk.hosts.values()].find(h=>h.spec.local)?.spec;
    const profile=local?.profile?.()?.id||null;
    if(!local||!!local.profile!==!!profile)return;
    return {format:1,version,scope:m.bound,origin:m.origin,profile,id:randomUUID(),startup:false};
}
function offerExit(root,c,current,pid,launch=start){
    if(!Number.isSafeInteger(pid)||pid<=0||!(c.version===version||newer(c.version,version))||config(root)?.id!==current?.id||
        fs.existsSync(file(root,"stopped")))return;
    const offer=randomUUID();
    save(file(root,"exit.json"),{...c,offer});
    return {offer,child:launch(root,["offer",String(pid),offer,current?.id||"-"],c.version)};
}
function updatingBusy(root,c){
    const r=read(root,"running.json");
    return r?.id===c.id&&r.busy===true&&state(root,c)!=="offline";
}
function wake(root){
    const sleeping=file(root,"until-start.json"),live=file(root,"background.json");
    if(fs.existsSync(file(root,"stopped"))||fs.existsSync(live)||read(root,"until-start.json")?.startup!==true)return;
    // Both the login shortcut and the editor may start at sign-in. Only
    // restore a suspended setting if neither has already published one.
    try{fs.linkSync(sleeping,live);fs.unlinkSync(sleeping);}catch{}
}
// A cloud install is already verified by the updater. Resolve the advertised
// version only through this user's local VS Code extension registry.
const listeners=new Set();
function installed(v){
    if(newer(v,version))for(const notify of listeners)notify(v);
}
function nextEdition(root,current,extensions,hint){
    try{
        const status=hint?{code:"installed",target:hint}:load(path.join(root,"release-status.json"),null);
        if(status?.code!=="installed"||!newer(status.target,current))return;
        const next=registered(status.target,extensions);
        if(next)return {v:next.version,source:path.resolve(next.file,"../..")};
    }catch{}
}
async function replace(root,c,next,safe,launch=start){
    if(!newer(next.v,c.version)||config(root)?.id!==c.id||!safe())return false;
    await prepareEdition(root,next.source,next.v);
    const ready=config(root);
    if(ready?.id!==c.id||ready.startup!==c.startup||!safe())return false;
    if(c.startup)await helper(tray(root,next.v),"startup");
    const current=config(root);
    if(current?.id!==c.id||current.startup!==c.startup||!safe())return false;
    save(file(root,"background.json"),{...c,version:next.v,id:randomUUID()});
    launch(root,["replace"],next.v);
    return true;
}
function consume(root,c,grant){
    const q=read(root,"invitation.json");
    if(!q||q.id!==c.id||q.until<Date.now()||q.until>Date.now()+60000||q.digest!==token(grant))return;
    fs.unlinkSync(file(root,"invitation.json"));return q;
}

function diagnostics(root,home=require("node:os").homedir()){
    const library=path.join(home,".share-codex-skills");
    function data(key){
        const p=path.join(library,key+".json");
        try{return safeFile(p,2097152)&&load(p)||{};}catch{return {};}
    }
    const cfg=data("harbor"),report=data("harbor-status"),c=config(root);
    const trusted=new (require("./mobileTrust").MobileTrust)(dir(root)).list().length;
    return {trusted,background:state(root,c),startup:c?.startup===true,review:cfg.review===true,auto:cfg.auto===true,
        checked:Number.isFinite(report.at)?report.at:undefined,
        issues:["issues","failures","conflicts"].reduce((n,k)=>n+(Array.isArray(report[k])?report[k].length:0),0)};
}

function controller(vscode,context,m,button,invite){
    const root=m.root,source=context.extensionPath,{window,workspace}=vscode;
    const vault=()=>new Vault(root,tray(root,armed?.version||version));
    let checking=false,lastAttempt=0,ownDigest;
    const stopped=()=>fs.existsSync(file(root,"stopped"));
    let armed,preparing=false,hint;
    const preferred=()=>nextEdition(root,version,path.dirname(source),hint)||{v:version,source};
    const notify=v=>{
        if(!newer(v,hint||version))return;
        hint=v;
        void (config(root)?ensure():prepare()).catch(()=>{});
    };
    listeners.add(notify);
    context.subscriptions.push({dispose:()=>listeners.delete(notify)});
    function disarm(){
        if(armed&&read(root,"exit.json")?.offer===armed.offer)fs.rmSync(file(root,"exit.json"),{force:true});
        armed=null;
    }
    async function prepare(){
        if(preparing||m.closed||!workspace.isTrusted||stopped()||process.platform!=="win32")return;
        const existing=config(root),c=existing||session(m);
        if(!c||!m.trust.list().some(r=>r.scope===c.scope))return disarm();
        const next=preferred();
        if(existing&&existing.version!==next.v)return;
        c.version=next.v;
        if(armed&&armed.version===next.v&&armed.id===existing?.id&&armed.scope===c.scope&&armed.startup===c.startup)return;
        if(!fs.existsSync(path.join(process.env.ProgramW6432||process.env.ProgramFiles,"nodejs","node.exe")))return;
        preparing=true;
        try{
            await prepareEdition(root,next.source,next.v);
            if(m.closed||!workspace.isTrusted||stopped()||preferred().v!==next.v||
                config(root)?.id!==existing?.id||!m.trust.list().some(r=>r.scope===c.scope))return;
            if(!existing){
                if(!m.current()||c.scope!==m.bound||!m.paired().length)return;
                for(const r of m.paired())await m.push.serial(r.id,async()=>{
                    const key=m.push.key(r.id),data=await context.secrets.get(key);
                    if(data&&m.current(r.id))await new Vault(root,tray(root,next.v)).store(key,data);
                    else vault().delete(key);
                });
                if(m.closed||!workspace.isTrusted||!m.current()||c.scope!==m.bound||!m.paired().length)return;
                recordWatches(root,c,m.push.watches);
            }
            const ticket=offerExit(root,c,existing,Number(process.env.VSCODE_PID)||process.ppid);
            if(!ticket)return;
            armed={...ticket,version:next.v,scope:c.scope,id:existing?.id,startup:c.startup};
            const ended=()=>{
                if(!m.closed&&armed?.offer===ticket.offer&&read(root,"exit.json")?.offer===ticket.offer)disarm();
            };
            ticket.child.once("error",ended);ticket.child.once("exit",ended);
        }finally{preparing=false;}
    }
    // Keep an encrypted, current copy for the exit offer. The foreground
    // store remains authoritative until the user actually chooses Yes.
    if(m.push){
        m.push.changed=()=>{
            if(armed&&!armed.id&&m.bound===armed.scope)recordWatches(root,armed,m.push.watches);
        };
        m.push.secrets={
            get:key=>context.secrets.get(key),
            async store(key,data){
                await context.secrets.store(key,data);
                if(armed&&!armed.id||preparing){
                    try{await vault().store(key,data);}catch{vault().delete(key);disarm();}
                }
            },
            async delete(key){vault().delete(key);await context.secrets.delete(key);}
        };
    }
    function cancel(){
        if(ownDigest&&read(root,"invitation.json")?.digest===ownDigest)
            try{fs.rmSync(file(root,"invitation.json"),{force:true});}catch{}
        ownDigest=null;
    }
    function health(){
        const c=config(root);
        if(!c)return;
        const status=state(root,c);
        button.text=status==="online"?"$(device-mobile) Фон":"$(device-mobile) …";
        button.tooltip=status==="online"?"Harbor · работает без окна VS Code":"Harbor · фон ожидает подключения. Проверьте диагностику.";
    }
    async function ensure(){
        const c=config(root);
        if(!c)return false;
        health();
        if(checking||m.closed||!workspace.isTrusted)return true;
        checking=true;
        try{
            const next=preferred();
            if(newer(next.v,c.version)){
                if(await replace(root,c,next,()=>!m.closed&&workspace.isTrusted&&!updatingBusy(root,c)))lastAttempt=Date.now();
                await prepare();
                return true;
            }
            if(c.version===next.v&&state(root,c)==="offline"&&Date.now()-lastAttempt>20000){
                lastAttempt=Date.now();
                await prepareEdition(root,next.source,c.version);
                if(!m.closed&&workspace.isTrusted&&config(root)?.id===c.id&&preferred().v===c.version&&state(root,c)==="offline")
                    start(root,[],c.version);
            }
            await prepare();
            return true;
        }finally{checking=false;}
    }
    async function resumePush(){
        if(config(root))return;
        for(const r of m.trust.list()){
            const key=m.push.key(r.id);
            if(!fs.existsSync(vault().path(key)))continue;
            if(!fs.existsSync(tray(root)))await prepareEdition(root,source);
            const data=await vault().get(key);
            if(data&&!config(root)&&m.trust.read(r.id)){
                await context.secrets.store(key,data);
                vault().delete(key);
            }
        }
    }
    async function enable(){
        const bound=m.bound,origin=m.origin;
        if(!bound||!m.enabled||m.mode!=="trusted"||!m.current()||!m.paired().length)
            throw Error("Сначала подключите доверенное устройство.");
        const answer=await window.showWarningMessage("Оставлять Harbor доступным после закрытия VS Code?",{modal:true,
            detail:"Только для доверенных устройств в Tailscale. Они смогут читать чаты, работать с файлами обмена, экраном и задачами этого профиля. Подписки Web Push будут храниться с защитой Windows. В трее появится значок Harbor. Автозапуск включается отдельно."},"Включить");
        if(answer!=="Включить")return;
        if(m.closed||!m.enabled||m.bound!==bound||!m.current())throw Error("Проверьте подключение телефона.");
        if(m.guestTimer||m.attempt||m.view||[...m.desk.hosts.values()].some(h=>[...h.chats.values()].some(t=>t.sending)))
            throw Error("Закончите передачу, приглашение или временный доступ.");
        if(!fs.existsSync(path.join(process.env.ProgramW6432||process.env.ProgramFiles,"nodejs","node.exe")))
            throw Error("Для фонового режима нужен Node.js x64.");
        const c=session(m);
        if(!c)throw Error("Проверьте профиль этого окна.");
        await prepareEdition(root,source);
        if(config(root)||!workspace.isTrusted||m.bound!==bound||!m.current()||m.closed||!m.paired().length)
            throw Error("Состояние изменилось, проверьте настройки.");
        const subscriptions=m.paired();
        for(const r of subscriptions){
            const key=m.push.key(r.id);
            await m.push.serial(r.id,async()=>{
                const data=await context.secrets.get(key);
                if(data)await vault().store(key,data);
                else vault().delete(key);
            });
        }
        if(config(root)||!workspace.isTrusted||m.bound!==bound||!m.current()||m.closed||!m.paired().length)
            throw Error("Состояние изменилось, проверьте настройки.");
        recordWatches(root,c,m.push.watches);
        fs.rmSync(file(root,"stopped"),{force:true});
        save(file(root,"background.json"),c);
        m.dispose();lastAttempt=0;
        await ensure();
        for(let i=0;i<32&&config(root)?.id===c.id&&state(root,c)!=="online";i++)await pause(500);
        health();
        if(state(root,c)==="online")void window.showInformationMessage("Harbor работает в фоне. Окно VS Code можно закрыть.");
        else void window.showWarningMessage("Harbor ожидает Tailscale и профиль. Проверьте «Компьютеры» перед закрытием окна.");
    }
    async function disable(c){
        if(!config(root)||config(root).id!==c.id)return;
        if(c.startup)await helper(tray(root,c.version),"manual");
        disarm();
        cancel();
        save(file(root,"stopped"),true);
        fs.rmSync(file(root,"background.json"),{force:true});
        for(let i=0;i<35&&fs.existsSync(file(root,"worker.lock"));i++)await pause(150);
        if(fs.existsSync(file(root,"worker.lock")))throw Error("Дождитесь остановки фонового доступа.");
        button.text="$(device-mobile)";
        button.tooltip="Фоновый доступ выключен";
        await resumePush();
    }
    async function choose(){
        const c=config(root);
        if(!c)return false;
        const active=state(root,c)==="online";
        const options=[
            {label:"$(copy) Скопировать постоянный адрес",op:"address"},
            {label:"$(clock) Автозапуск при входе в Windows · "+(c.startup?"выключить":"включить"),op:"startup"},
            {label:"$(circle-slash) Отключить фон и автозапуск",op:"off"},proxyItem];
        if(active)options.unshift({label:"$(device-mobile) Доверить телефон по QR-коду",op:"qr"},{label:"$(link) Пригласить другой ПК",op:"link"});
        for(const r of m.trust.list().filter(r=>r.scope===c.scope))
            options.push({label:"Отозвать доступ · "+r.name,description:r.id.slice(0,6),revoke:r.id});
        const item=await window.showQuickPick(options,{title:"Harbor в фоне · "+(active?"подключён":"ожидает подключения")});
        if(!item||m.closed||!workspace.isTrusted||c.id!==config(root)?.id)return true;
        if(item.op==="proxy"){
            await vscode.commands.executeCommand(proxyCommand);
        }else if(item.op==="off"){
            await disable(c);
            void window.showInformationMessage("Фоновый доступ выключен. Через значок телефона можно снова открыть доступ из окна Harbor.");
        }else if(item.op==="address")await vscode.env.clipboard.writeText(c.origin+"/");
        else if(item.op==="startup"){
            await helper(tray(root,c.version),c.startup?"manual":"startup");
            if(config(root)?.id===c.id){
                save(file(root,"background.json"),{...c,startup:!c.startup});
                await prepare();
            }
        }else if(item.revoke){
            if(await window.showWarningMessage("Отозвать доступ к Harbor для этого устройства?",{modal:true},"Отозвать")==="Отозвать"){
                m.trust.forget(item.revoke);
                const key=m.push.key(item.revoke);vault().delete(key);await context.secrets.delete(key);
                if(!m.trust.list().some(r=>r.scope===c.scope))await disable(c);
            }
        }else if(active){
            const grant=require("node:crypto").randomBytes(32).toString("hex");
            ownDigest=token(grant);
            save(file(root,"invitation.json"),{id:c.id,digest:ownDigest,until:Date.now()+60000});
            await invite(item.op==="link",false,c.origin+"/#"+grant,c.origin);
        }
        return true;
    }
    return {ensure,health,choose,cancel,enable,prepare,disarm,resumePush,stopped,wake:()=>wake(root),configured:()=>!!config(root),
        restart(){if(!config(root))fs.rmSync(file(root,"stopped"),{force:true});}};
}
module.exports={diagnostics,controller,config,dir,file,edition,version,tray,read,state,pinned,install,helper,Vault,loadWatches,recordWatches,consume,
    session,offerExit,updatingBusy,installed,nextEdition,replace,wake};
