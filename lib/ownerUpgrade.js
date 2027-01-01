"use strict";
// The elected desktop owner is the only process allowed to publish its
// successor. A proxy can advertise a version, never a path or a command.
const path=require("node:path"),fs=require("node:fs");
const {fork}=require("node:child_process");
const {createHash}=require("node:crypto");
const {load,save}=require("./model");
const {idleThreads,accountKey,audit}=require("./deskRuntime");
const {sameFolder}=require("./deskActivity");
const id="dsm2201.codex-handoff";
const valid=v=>typeof v==="string"&&/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(v);
function newer(a,b){
    if(!valid(a)||!valid(b))return false;
    const other=b.split(".");
    for(const [i,n] of a.split(".").entries())if(+n!==+other[i])return +n>+other[i];
    return false;
}
function version(dir=__dirname){
    try{
        const pkg=load(path.join(dir,"launcher.json"),null);
        if(pkg&&valid(pkg.version))return pkg.version;
        const p=load(path.resolve(dir,"../package.json"),null);
        if(p?.publisher+"."+p?.name===id&&valid(p.version))return p.version;
    }catch{}
}
function registered(wanted,extensions=path.join(require("node:os").homedir(),".vscode","extensions")){
    if(!valid(wanted))return;
    const entries=load(path.join(extensions,"extensions.json"),[]);
    if(!Array.isArray(entries))return;
    const matches=entries.filter(x=>x?.identifier?.id===id&&x.version===wanted&&
        [id+"-"+wanted,id+"-"+wanted+"-win32-x64"].includes(x.relativeLocation));
    if(matches.length!==1)return;
    const lib=path.join(extensions,matches[0].relativeLocation,"lib");
    const file=path.join(lib,"deskHost.js");
    if(!path.relative(fs.realpathSync(file),file)&&version(lib)===wanted)return {file,version:wanted};
}
function candidate(dir,old,wanted,extensions){
    // Local launchers are updated in place, stamp last. SSH relays can
    // instead run directly from a versioned extension directory.
    const current=version(dir);
    if(newer(current,old)&&!newer(wanted,current))return {file:path.join(dir,"deskHost.js"),version:current};
    // The cloud installer may finish before the next activation refreshes a
    // staged launcher. Only accept the exact VS Code registration for this
    // user, never a path sent by the client or an arbitrary sibling folder.
    if(newer(wanted,old)&&current&&fs.existsSync(path.join(dir,"launcher.json"))){
        return registered(wanted,extensions);
    }
    if(!newer(wanted,old)||path.basename(dir)!=="lib")return;
    const parent=path.resolve(dir,"../..");
    if(!path.basename(path.dirname(dir)).toLowerCase().startsWith(id+"-"))return;
    for(const entry of fs.readdirSync(parent,{withFileTypes:true})){
        const name=entry.name.toLowerCase(),prefix=id+"-"+wanted;
        if(!entry.isDirectory()||entry.isSymbolicLink()||!(name===prefix||name.startsWith(prefix+"-")))continue;
        const lib=path.join(parent,entry.name,"lib");
        if(version(lib)===wanted&&!path.relative(fs.realpathSync(lib),lib))return {file:path.join(lib,"deskHost.js"),version:wanted};
    }
}
async function account(call,requireIdentity=false){
    const info=await call("account/read",{refreshToken:false});
    const a=info.account;
    if(requireIdentity&&!(a&&(info.userId||a.id||a.accountId||a.email)))throw Error("profile");
    const key=accountKey(info);
    return createHash("sha256").update(key).digest("hex");
}
function free(o){
    const r=o.runtime;
    // Let pending journal writes finish. A fresh continuation has a
    // short-lived, in-memory receipt used to archive the previous tab.
    if(o.memory)for(const d of o.memory.rows.values()){
        if(d.timer||o.memory.recent.get(d)?.at>Date.now()-120000)return false;
    }
    return !!(o.started&&!o.busy&&!o.restoring.size&&!o.archiving.size&&!r.switching&&!r.broken&&
        !r.current.dead&&!r.queue.length&&!r.closed&&[...o.clients].every(c=>c.ready));
}
async function snapshot(o,deadline){
    const call=(m,p)=>o.runtime.current.call(m,p,deadline);
    const viewers=new Set([...o.clients].flatMap(c=>[...c.chats]));
    const loaded=await idleThreads(call,viewers);
    const chats=[];
    for(const key of viewers){
        const cwd=o.metadata.get(key)?.cwd||[...o.clients].map(c=>c.folders?.get(key)?.cwd).find(Boolean)||loaded.get(key);
        if(!cwd)throw Error("busy");
        chats.push([key,cwd]);
    }
    return {account:await account(call),chats,init:o.initParams,seen:[...o.seen],finished:[...o.finished]};
}
async function preflight(o,data){
    const e=o.runtime.current,deadline=Date.now()+15000;
    const call=(m,p)=>e.call(m,p,deadline);
    o.initParams=data.init;
    e.checkingAccount=true;
    try{
        o.init=await call("initialize",data.init);
        e.send({method:"initialized"});
        if(await account(call)!==data.account)throw Error("profile");
    }finally{e.checkingAccount=false;}
    // A login notification is not proof of identity. Confirm the same account
    // again with the original strict event guard before any thread is read.
    if(e.accountNotice&&await account(call,true)!==data.account)throw Error("profile");
    for(const [threadId,cwd] of data.chats){
        const {thread}=await call("thread/read",{threadId,includeTurns:false});
        if(thread?.id!==threadId||thread.ephemeral||!["idle","notLoaded"].includes(thread.status?.type)||
            !sameFolder(o.projects.cwd(threadId,thread.cwd),cwd))throw Error("folder");
    }
    if(o.busy||e.dead||e.unsafe||o.runtime.resolve()?.identity!==e.install.identity)throw Error("changed");
    o.started=true;o.seen=new Map(data.seen);o.finished=new Map(data.finished);
}
function manager(o,record,file,existing,retire){
    let wanted,attempting=false,next=0,failures=0,reported;
    const status=(state,target)=>{
        if(reported===state+target)return;
        reported=state+target;
        audit(file,{state,reason:"harborUpdate",harbor:record.harbor,target});
        o.runtime.upgrade={state,target};
        // After the commit the successor owns the runtime file.
        if(state==="replaced")o.runtimeState({...o.runtime.info,upgrade:o.runtime.upgrade});
        else o.runtime.publish();
    };
    async function check(){
        if(!record.harbor||attempting||Date.now()<next)return;
        next=Date.now()+10000;
        let target;
        try{target=candidate(__dirname,record.harbor,wanted);}catch{return;}
        if(!target)return;
        const v=target.version;
        if(!free(o))return status("waiting",v);
        attempting=true;
        const generation=o.generation,engine=o.runtime.current;
        const stable=()=>free(o)&&engine===o.runtime.current&&o.generation===generation&&existing(file)?.pipe===record.pipe;
        let child;
        try{
            const data=await snapshot(o,Date.now()+12000);
            if(!stable())throw Error("busy");
            child=fork(target.file,["standby"],{cwd:require("node:os").homedir(),execArgv:[],
                windowsHide:true,detached:true,stdio:["ignore","ignore","ignore","ipc"]});
            const ready=await new Promise((resolve,reject)=>{
                const timer=setTimeout(()=>reject(Error("timeout")),18000);
                const fail=()=>{clearTimeout(timer);reject(Error("start"));};
                child.on("error",fail);child.once("exit",fail);
                child.once("message",m=>{clearTimeout(timer);resolve(m);});
                child.send({file,data},e=>{if(e)fail();});
            });
            if(ready?.pid!==child.pid||ready.harbor!==v||!child.connected||child.exitCode!==null||
                !/^[a-f0-9]{64}$/.test(ready.pipe)||!/^[a-f0-9]{64}$/.test(ready.auth))throw Error("start");
            if(!stable()||version(path.dirname(target.file))!==v||newer(wanted,v))throw Error("busy");
            // Nothing asynchronous between the final check and atomic commit.
            // The child checks the registration even on unexpected IPC loss.
            save(file,ready);
        }catch(e){
            if(child?.connected)child.disconnect();
            child?.unref();
            const busy=e.message==="busy";
            next=Date.now()+(busy?5000:Math.min(900000,30000*2**Math.min(failures++,5)));
            status(busy?"waiting":"failed",v);
            attempting=false;
            return;
        }
        status("replaced",v);
        if(child.connected)child.disconnect();
        child.unref();
        retire();
    }
    return {check,get attempting(){return attempting;},request(v){
        if(newer(v,wanted||record.harbor)){
            wanted=v;
            // A launcher stamp can be discovered before the first new proxy.
            // Only a genuinely newer version can bypass a failed preflight.
            if(o.runtime.upgrade?.state!=="failed"||newer(v,o.runtime.upgrade.target))next=0;
        }
    }};
}
module.exports={version,newer,registered,candidate,manager,preflight,free};
