"use strict";
const path=require("node:path"),fs=require("node:fs");
const {config,version,file,tray,Vault,helper,pinned,consume,loadWatches,recordWatches,read,nextEdition,replace}=require("./background");
const {save}=require("./model");
const {Mobile}=require("./mobile");
const {MobileProxy}=require("./mobileProxy");
const {devices}=require("../desk/connections");
const {MobilePush}=require("./mobilePush");

// Only resume read subscriptions. Any changes, replies, queue actions or
// steer requests must still come from a live authenticated client.
async function follow(m){
    if(m.workers?.paused)return;
    const unique=new Set();
    for(const [id,slots] of m.push.watches){
        if(!m.current(id)){m.push.forget(id);continue;}
        for(const t of slots){
            if(!t||!m.current(id)||!m.enabled||m.workers?.paused)continue;
            const key=t.host+"/"+t.threadId;
            if(unique.has(key))continue;
            unique.add(key);
            const h=m.desk.hosts.get(t.host);
            if(!h?.spec.durable)continue;
            const chat=h.chats.get(t.threadId);
            if(chat&&h.bridge.connected&&chat.subscribed===h.bridge.generation){chat.touched=Date.now();continue;}
            try{await m.desk.perform({action:"watch",host:t.host,threadId:t.threadId},AbortSignal.timeout(25000));}catch{}
        }
    }
}
function create(root,c,make=devices){
    const current=()=>config(root)?.id===c.id;
    const m=new Mobile(root,()=>{},async name=>{
        if(!current()||!/^[\p{L}\d _-]{1,63}$/u.test(name))return false;
        try{await helper(tray(root),"approve",name);return current();}catch{return false;}
    });
    function specs(){
        const rows=make(root,true,store=>pinned(store,c.profile));
        if(!!rows.find(s=>s.local)?.profile!==!!c.profile||rows.some(s=>!s.durable))throw Error("profile");
        return rows;
    }
    let routes;
    m.specs=()=>{
        const rows=specs();routes=rows.map(s=>s.id).sort().join(",");
        return rows;
    };
    m.checkWindow=()=>{
        if(!current()||m.bound!==c.scope||m.origin!==c.origin||specs().map(s=>s.id).sort().join(",")!==routes)
            throw Error("changed");
    };
    m.desktops=()=>Object.fromEntries([...m.desk.hosts].map(([id,h])=>[id,h.bridge.connected?"Harbor · подключён":"Harbor · ожидание"]));
    m.takeInvitation=grant=>consume(root,c,grant);
    m.push=new MobilePush(new Vault(root,tray(root)),id=>m.enabled&&m.current(id));
    m.push.changed=()=>{if(current())recordWatches(root,c,m.push.watches);};
    return m;
}
function acquire(root){
    // Session-local tray mutex plus a per-storage lock for a second RDP login.
    const lock=file(root,"worker.lock");
    for(let i=0;i<2;i++){
        try{fs.writeFileSync(lock,String(process.pid),{flag:"wx",mode:0o600});return ()=>{
            try{if(fs.readFileSync(lock,"utf8")===String(process.pid))fs.unlinkSync(lock);}catch{}
        };}catch(e){if(e.code!=="EEXIST")return;}
        const pid=Number(fs.readFileSync(lock,"utf8"));
        if(!Number.isSafeInteger(pid)||pid<1)return;
        try{process.kill(pid,0);return;}catch(e){if(e.code!=="ESRCH")return;}
        if(fs.readFileSync(lock,"utf8")===String(pid))fs.unlinkSync(lock);
    }
}
async function revokeEmpty(root,c,trust,remove=()=>helper(tray(root),"manual")){
    if(trust.list().some(r=>r.scope===c.scope)||config(root)?.id!==c.id)return false;
    save(file(root,"stopped"),true);
    fs.rmSync(file(root,"background.json"),{force:true});
    fs.rmSync(file(root,"watches.json"),{force:true});
    if(c.startup)await remove();
    return true;
}
function main(root){
    const c=config(root);
    if(!c||version!==c.version)return;
    const release=acquire(root);
    if(!release)return;
    const m=create(root,c);
    const proxy=new MobileProxy().start();
    let next=0,monitoring=false,retry=2000,followAt=0,stopped=false,last="",checkAt=0,upgrading=false;
    const idle=()=>!stopped&&!m.opening&&!m.workers?.busy()&&!m.workers?.changing;
    const stop=()=>{
        if(stopped)return;
        stopped=true;m.closed=true;proxy.dispose();m.dispose();
        try{if(read(root,"running.json")?.id===c.id)fs.unlinkSync(file(root,"running.json"));}catch{}
        release();process.exit(0);
    };
    process.on("exit",release);
    process.stdin.resume();process.stdin.on("end",stop);
    process.stdout.on("error",stop);
    function tick(){
        if(config(root)?.id!==c.id)return stop();
        if(!m.trust.list().some(r=>r.scope===c.scope)){
            clearInterval(timer);
            m.closed=true;m.dispose();
            void revokeEmpty(root,c,m.trust).then(stop,stop);
            return;
        }
        if(m.enabled&&(!m.current()||!m.paired().length)){m.dispose();next=Date.now()+15000;}
        if(!m.enabled&&!m.opening&&Date.now()>=next){
            next=Date.now()+retry;
            m.start("trusted").then(()=>{
                if(!m.current())return m.dispose();
                loadWatches(root,c,m.push,m.trust);
                retry=2000;followAt=0;
            }).catch(()=>{retry=Math.min(60000,retry*2);next=Date.now()+retry;});
        }
        if(m.enabled&&!monitoring&&Date.now()>=followAt){
            monitoring=true;followAt=Date.now()+45000;
            follow(m).catch(()=>{}).finally(()=>{monitoring=false;});
        }
        const msg=m.enabled?"online":"waiting";
        if(last!==msg){last=msg;process.stdout.write(msg+"\n");}
        save(file(root,"running.json"),{id:c.id,online:m.enabled,at:Date.now(),busy:!idle()});
        // The editor can exit while a phone call is keeping the worker busy.
        // Recheck the installed cloud release locally after that call ends.
        if(!upgrading&&idle()&&Date.now()>=checkAt){
            checkAt=Date.now()+15000;
            const target=nextEdition(root,version);
            if(target){
                upgrading=true;
                replace(root,c,target,idle).then(changed=>{if(changed)stop();})
                    .catch(()=>{checkAt=Date.now()+120000;}).finally(()=>{upgrading=false;});
            }
        }
    }
    const run=()=>{try{tick();}catch{stop();}};
    const timer=setInterval(run,2500);run();
}
if(require.main===module)main(path.resolve(__dirname,"../../.."));
module.exports={acquire,create,follow,revokeEmpty};
