"use strict";
// One runtime per profile/session owner. Only the elected engine receives
// client traffic. A replacement has a separate, read/attach-only RPC channel.
const fs=require("node:fs"),os=require("node:os");
const {spawn}=require("node:child_process");
const {createInterface,stringify}=require("./rpcLines");
const {resolveCodex,inspect,cliVersion}=require("./codexInstall");
const {sameFolder}=require("./deskActivity");
const {save,load}=require("./model");
const {createHash}=require("node:crypto");
const writes=new Set(["turn/start","turn/steer","thread/start","thread/fork","thread/queue/add",
    "thread/queue/start","thread/compact/start","command/exec","handoff/continue","handoff/archivePrevious","handoff/project/bind","handoff/project/new","handoff/move"]);
class Engine {
    constructor(install,args,env,receive,exit,cwd=os.homedir()){
        this.install=install;
        this.pending=new Map();this.serial=0;
        const child=this.child=spawn(install.exe,args,{env:{...env,HANDOFF_CODEX:install.exe},
            cwd,windowsHide:true,stdio:["pipe","pipe","ignore"]});
        this.pid=child.pid;
        const finish=()=>{
            if(this.dead)return;
            this.dead=true;
            for(const reply of this.pending.values())reply({});
            this.pending.clear();
            exit(this);
        };
        child.once("error",finish);child.once("exit",finish);child.stdin.on("error",finish);
        createInterface({input:child.stdout,crlfDelay:Infinity}).on("error",finish).on("line",line=>{
            let m;try{m=JSON.parse(line);}catch{return;}
            if(!m||this.dead)return;
            if(!m.method&&this.pending.has(m.id))return this.pending.get(m.id)(m);
            receive(this,m);
        });
    }
    send(m){
        if(!this.dead&&this.child.stdin.writable)this.child.stdin.write(stringify(m)+"\n");
    }
    call(method,params,deadline,maxWait=5000){
        return new Promise((resolve,reject)=>{
            if(this.dead||deadline<=Date.now())return reject(Error("unavailable"));
            const id="runtime:"+ ++this.serial;
            const timer=setTimeout(()=>reply({}),Math.min(maxWait,deadline-Date.now()));
            const reply=m=>{
                clearTimeout(timer);this.pending.delete(id);
                if(m.error||!m.result)reject(Error("rpc"));else resolve(m.result);
            };
            this.pending.set(id,reply);
            this.send({id,method,params});
        });
    }
    stop(){
        this.child.stdin.end();
        // Only our own discarded candidate or idle retired child, never a PID
        // obtained from disk, never another owner's Windows session.
        setTimeout(()=>{if(this.child.exitCode===null&&this.child.signalCode===null)this.child.kill();},5000).unref();
    }
}
// A pre-fix owner may outlive the VS Code update, even after its idle
// timeout: its lost page is still pending. Leave that owner and any running
// turn alone. A separate local reader can only read persisted idle pages.
async function readLostPage({method,params,current,live,open}){
    const threadId=params?.threadId;
    if(!["thread/turns/list","thread/items/list"].includes(method)||
       typeof threadId!=="string"||!threadId||!current())return;
    const before=await live();
    const idle=t=>t?.id===threadId&&!t.ephemeral&&["idle","notLoaded"].includes(t.status?.type);
    if(!idle(before)||!before.path||!before.cwd||!Number.isFinite(before.updatedAt)||!current())return;
    const same=t=>idle(t)&&sameFolder(t.path,before.path)&&sameFolder(t.cwd,before.cwd)&&t.updatedAt===before.updatedAt;
    const reader=open(),deadline=Date.now()+14000;
    try{
        await reader.call("initialize",{clientInfo:{name:"handoff_desk",title:"Codex Harbor",version:"0.1.0"},
            capabilities:{experimentalApi:true}},deadline);
        reader.send({method:"initialized"});
        const check=await reader.call("thread/read",{threadId,includeTurns:false},deadline);
        if(!current()||!same(check.thread))return;
        const result=await reader.call(method,params,deadline);
        if(!current()||!Array.isArray(result?.data)||!same(await live())||!current())return;
        return result;
    }finally{reader.stop();}
}
function accountKey(r){
    const a=r.account;
    if(!a&&r.requiresOpenaiAuth!==false)throw Error("profile");
    return JSON.stringify([r.userId,a?.type,a?.id,a?.accountId,a?.email?.toLowerCase()]);
}
async function idleThreads(call,subscribed=new Set()){
    const ids=new Set();
    let cursor;
    do{
        const page=await call("thread/loaded/list",{cursor,limit:100});
        if(!Array.isArray(page.data)||ids.size>1024)throw Error("unknown");
        for(const id of page.data){
            if(typeof id!=="string"||!id||ids.has(id))throw Error("unknown");
            ids.add(id);
        }
        cursor=page.nextCursor;
        if(cursor&&!page.data.length)throw Error("unknown");
    }while(cursor);
    const loaded=new Map();
    for(const threadId of ids){
        const {thread}=await call("thread/read",{threadId,includeTurns:false});
        if(thread?.id!==threadId||!thread.cwd||thread.status?.type!=="idle")throw Error("busy");
        // Temporary threads have no queue or persisted history. Never retire
        // one that a viewer still needs, even when it reports idle.
        if(thread.ephemeral){
            if(subscribed.has(threadId))throw Error("busy");
            continue;
        }
        const queue=await call("thread/queue/list",{threadId});
        if(queue.data?.length!==0||queue.nextCursor)throw Error("busy");
        loaded.set(threadId,thread.cwd);
    }
    return loaded;
}
function audit(file,data){
    // No RPC payloads, Windows usernames, paths, pipe tokens or free text.
    try{
        const log=file+".log";
        if(fs.existsSync(log)&&fs.statSync(log).size>65536)fs.renameSync(log,log+".previous");
        fs.appendFileSync(log,JSON.stringify({at:Date.now(),...data})+"\n",{mode:0o600});
    }catch{}
}
// A crashing executable must not cause every reconnecting proxy to start
// another copy. Scope the fuse to this exact install and owner registration.
function crashLimit(file,install,record=false,now=Date.now()){
    const key=createHash("sha256").update(install.identity).digest("hex");
    const state=file+".failures";
    let data;
    try{data=load(state,null);}catch{}
    const times=data?.key===key&&Array.isArray(data.times)?
        data.times.filter(t=>Number.isSafeInteger(t)&&t<=now&&now-t<60000).slice(-3):[];
    if(record){
        times.push(now);
        try{save(state,{key,times});}catch{}
    }
    return times.length>=3;
}
class Runtime {
    constructor(owner,{env,args,file,resolve=resolveCodex,probe=inspect,version=cliVersion,engine=Engine,exit}){
        this.owner=owner;this.file=file;this.env=env;this.resolve=()=>resolve(env.HANDOFF_CODEX);
        this.probe=probe;this.version=version;
        this.queue=[];this.failures=0;this.next=0;this.attempts=[];
        this.open=install=>new engine(install,args,env,(e,m)=>{
            if(e===this.current){
                if(this.standby){
                    // Codex can announce the signed-in account during initialization.
                    // Accept one notification only during the first identity check.
                    if(e.checkingAccount&&!e.accountNotice&&m.method==="account/updated"&&m.id===undefined&&
                        typeof m.params?.authMode==="string"&&m.params.authMode)e.accountNotice=true;
                    else if(m.method&&(m.id!==undefined||m.method==="turn/started"||m.method==="account/updated"))e.unsafe=true;
                    return;
                }
                if(m.id!==undefined&&m.method||m.method==="turn/started"||m.method==="account/updated")this.changed=true;
                owner.fromCodex(m);
            }else if(!e.retired&&(m.id!==undefined&&m.method||m.method==="turn/started")){
                e.unsafe=true;
                if(m.id!==undefined)e.send({id:m.id,error:{code:-32000,message:"Desk not attached"}});
            }
        },e=>{
            if(e!==this.current)return;
            if(!this.closed&&!this.standby){
                crashLimit(file,e.install,true);
                audit(file,{state:"failed",reason:"appServerExit",version:e.install.version});
            }
            exit();
        });
    }
    start(){
        const install=this.resolve();
        if(!install)throw Error("HANDOFF_CODEX");
        if(crashLimit(this.file,install))throw Error("HANDOFF_COOLDOWN");
        this.current=this.open(install);
        this.status("ready","startup");
        this.identify(this.current);
    }
    identify(engine){
        void this.version(engine.install.exe).then(v=>{
            if(this.current===engine&&this.probe(engine.install.exe).identity===engine.install.identity){
                engine.cli=v;this.status(this.info.state,this.info.reason);
            }
        }).catch(()=>{});
    }
    status(state,reason){
        const e=this.current;
        const info={state,reason,harbor:this.owner.harbor,pid:e.pid,version:e.install.version,cli:e.cli||"unknown"};
        if(JSON.stringify(info)===JSON.stringify(this.info))return;
        this.info=info;
        if(this.standby)return;
        audit(this.file,info);
        this.publish();
    }
    publish(){
        if(this.closed||this.standby)return;
        const info={...this.info,upgrade:this.upgrade};
        // Local owner metadata only. The absolute path is never forwarded to
        // the health view, another machine, or the append-only event log.
        try{save(this.file+".runtime",{owner:process.pid,exe:this.current.install.exe,...info});}catch{}
        this.owner.runtimeState(info);
    }
    // Never queue a previously dispatched request. During cutover the only
    // buffered messages are fresh frames that have not reached either engine.
    input(s,m){
        if(!m||typeof m!=="object")return;
        if(writes.has(m.method)||m.method==="initialize"||m.method==="handoff/attach"||
            (m.method==="handoff/voice"&&m.params?.op==="start"))this.check();
        if(this.switching){
            if(this.queue.length>=256)return s.destroy();
            this.queue.push({s,m,at:Date.now()});return;
        }
        this.forward(s,m);
    }
    forward(s,m){
        if(!this.owner.clients.has(s))return;
        if(writes.has(m.method)&&this.broken)
            return this.owner.reject(s,m.id,"Файлы Codex недоступны. Новая задача не отправлена. Desk ждёт восстановления.");
        this.owner.fromClient(s,m);
    }
    check(){
        if(this.switching||!this.current||this.closed)return;
        const old=this.current.install,actual=this.probe(old.exe),target=this.resolve();
        this.broken=actual.missing.length>0;
        if(!target)return this.status("missing",this.broken?"filesMissing":"noInstallation");
        if(target.identity===old.identity){
            this.next=this.failures=0;
            if(this.info.state!=="ready")this.status("ready","intact");
            return;
        }
        const reason=this.broken?(actual.missing.includes("codex.exe")?"executableMissing":"helperMissing"):
            old.exe===target.exe?"filesReplaced":"extensionChanged";
        if(this.target!==target.identity){this.next=this.failures=0;this.target=target.identity;}
        const o=this.owner;
        if(!o.started||o.busy)return this.status(this.broken?"blocked":"waiting",reason);
        if(Date.now()<this.next)return;
        this.attempts=this.attempts.filter(at=>at>Date.now()-60000);
        if(this.attempts.length>=4)return this.status("waiting","cooldown");
        this.switching=true;
        this.status("updating",reason);
        this.transition=this.replace(target).then(()=>{
            this.next=this.failures=0;this.broken=false;
            o.restoring.clear();
            this.status("ready",reason);
        },error=>{
            const busy=error.message==="busy";
            this.next=Date.now()+(busy?5000:Math.min(900000,15000*2**Math.min(6,this.failures++)));
            this.status(busy?"waiting":"failed",error.message==="profile"?"profileMismatch":reason);
        }).finally(()=>{
            this.switching=false;
            // The updater may have removed files while the candidate was
            // being checked. Never flush a new command into a broken engine.
            this.broken=this.probe(this.current.install.exe).missing.length>0;
            for(const {s,m,at} of this.queue.splice(0)){
                if(!this.owner.clients.has(s))continue;
                if(Date.now()-at>15000&&m.method&&m.id!==undefined)
                    this.owner.reject(s,m.id,"Истекло время ожидания. Запрос не отправлен.");
                else this.forward(s,m);
            }
        });
    }
    async replace(target){
        const o=this.owner,old=this.current,deadline=Date.now()+14000;
        this.changed=false;
        const stable=()=>{
            if(this.changed||o.busy||old.dead||Date.now()>deadline)throw Error("busy");
        };
        const before=(method,p)=>old.call(method,p,deadline);
        const viewers=new Set([...o.clients].flatMap(s=>[...s.chats]));
        const loaded=await idleThreads(before,viewers);
        for(const [id,raw] of loaded)if(viewers.has(id)&&o.projects)loaded.set(id,o.projects.cwd(id,raw));
        const account=accountKey(await before("account/read",{refreshToken:false}));
        stable();
        const chats=new Map();
        for(const s of o.clients)for(const id of s.chats){
            const cwd=o.metadata.get(id)?.cwd||s.folders?.get(id)?.cwd||loaded.get(id);
            if(!cwd||loaded.has(id)&&!sameFolder(loaded.get(id),cwd))throw Error("folder");
            chats.set(id,cwd);
        }
        this.attempts.push(Date.now());
        const fresh=this.open(target);
        try{
            const call=(method,p)=>fresh.call(method,p,deadline);
            const init=await call("initialize",o.initParams);
            fresh.send({method:"initialized"});
            if(accountKey(await call("account/read",{refreshToken:false}))!==account)throw Error("profile");
            for(const [threadId,cwd] of chats){
                stable();
                const {thread}=await call("thread/read",{threadId,includeTurns:false});
                o.projects?.projectThread(thread);
                if(thread?.id!==threadId||!sameFolder(thread.cwd,cwd)||
                    !["notLoaded","idle"].includes(thread.status?.type))throw Error("folder");
                const resume={threadId,excludeTurns:true};
                const r=await call("thread/resume",o.projects?.prepare("thread/resume",resume)??resume);
                const raw=r.thread?.cwd;
                o.projects?.projectThread(r.thread);
                if(r.thread?.id!==threadId||!sameFolder(r.thread.cwd,cwd)||r.thread.status?.type!=="idle")throw Error("resume");
                if(!sameFolder(raw,cwd)){
                    // Some builds return the original persisted workspace on
                    // resume. Confirm the effective cwd on the idle candidate.
                    stable();
                    await call("thread/settings/update",{threadId,cwd,runtimeWorkspaceRoots:[cwd]});
                    const check=await call("thread/read",{threadId,includeTurns:false});
                    if(check.thread?.id!==threadId||!require("./chatProjects").same(check.thread.cwd,cwd)||
                        check.thread.status?.type!=="idle")throw Error("folder");
                }
            }
            stable();
            if(fresh.dead||fresh.unsafe||this.resolve()?.identity!==target.identity)throw Error("changed");
            this.current=fresh;o.init=init;
            o.migration?.env.close();
            old.retired=true;old.stop();
            this.identify(fresh);
        }catch(e){fresh.retired=true;fresh.stop();throw e;}
    }
    stop(){this.closed=true;this.current.stop();}
}
module.exports={accountKey,Runtime,Engine,idleThreads,audit,crashLimit,readLostPage};
