"use strict";
const {generateKeyPairSync,randomBytes}=require("node:crypto");

// Subscription URLs are capabilities. Accept only vendor push services and
// never follow redirects, forward a chat transcript or log endpoint details.
function subscription(value){
    const invalid=()=>{throw Error("Браузер вернул неподдерживаемую подписку Web Push.");};
    if(typeof value?.endpoint!=="string"||value.endpoint.length>3072)invalid();
    let url;
    try{url=new URL(value.endpoint);}catch{invalid();}
    if(url.protocol!=="https:"||url.port||url.username||url.password||url.hash||url.pathname==="/"||
        !/^(?:fcm\.googleapis\.com|(?:[a-z0-9-]+\.)?updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/.test(url.hostname))invalid();
    const {auth,p256dh}=value.keys||{};
    if(typeof auth!=="string"||!/^[\w-]{22}$/.test(auth)||typeof p256dh!=="string"||
        !/^[\w-]{87}$/.test(p256dh)||Buffer.from(p256dh,"base64url")[0]!==4)invalid();
    return {endpoint:url.href,keys:{auth,p256dh},expirationTime:null};
}
function keys(){
    const pair=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
    const {x,y,d}=pair.privateKey.export({format:"jwk"});
    return {subject:"https://github.com/dsm2201/vscode-codex-harbor",privateKey:d,
        publicKey:Buffer.concat([Buffer.from([4]),Buffer.from(x,"base64url"),Buffer.from(y,"base64url")]).toString("base64url")};
}
async function payload(data,sub,vapid){
    const lib=require("node:fs").existsSync(require("node:path").join(__dirname,"pushBundle.js"))
        ?require("./pushBundle"):await import("@block65/webcrypto-web-push");
    return lib.buildPushPayload({data,options:{ttl:120,urgency:"high"}},sub,vapid);
}
class MobilePush {
    constructor(secrets,allowed,send=globalThis.fetch){
        this.secrets=secrets;this.allowed=allowed;this.send=send;
        this.watches=new Map();this.testing=new Map();this.pending=new Map();
    }
    key(id){return "harbor.webPush."+id;}
    reset(){this.watches.clear();this.testing.clear();}
    forget(id){
        this.watches.delete(id);this.testing.delete(id);
        this.serial(id,()=>this.secrets.delete(this.key(id))).catch(()=>{});
    }
    serial(id,fn){
        const job=(this.pending.get(id)||Promise.resolve()).catch(()=>{}).then(fn);
        this.pending.set(id,job);
        return job.finally(()=>{if(this.pending.get(id)===job)this.pending.delete(id);});
    }
    watch(id,slot,host,threadId){
        if(!id||!Number.isInteger(slot)||slot<0||slot>2)return;
        if(!this.watches.has(id))this.watches.set(id,[]);
        const old=this.watches.get(id)[slot];
        if(old?.host===host&&old?.threadId===threadId)return;
        this.watches.get(id)[slot]={host,threadId};
        try{this.changed?.();}catch{}
    }
    async read(id){
        const raw=await this.secrets.get(this.key(id));
        return raw&&JSON.parse(raw);
    }
    configure(id,p){
        return this.serial(id,async()=>{
            if(!this.allowed(id)||!this.secrets)throw Error("Сначала подключи доверенное устройство.");
            const previous=await this.read(id);
            const state=previous||{vapid:keys()};
            if(p.action==="pushSave")state.sub=subscription(p.subscription);
            if(p.action==="pushOff")delete state.sub;
            if(!this.allowed(id))throw Error("Доступ отозван.");
            if(!previous||p.action==="pushSave"||p.action==="pushOff")
                await this.secrets.store(this.key(id),JSON.stringify(state));
            if(p.action==="pushTest"){
                if(this.testing.get(id)>Date.now()-15000)throw Error("Повтори проверку через 15 секунд.");
                this.testing.set(id,Date.now());
                if(!await this.deliver(id,state,{kind:"test"}))throw Error("Проверь настройки уведомлений и связь с push-службой.");
            }
            return {key:state.vapid.publicKey,enabled:!!state.sub};
        });
    }
    resolve(id,event){
        return this.serial(id,async()=>{
            if(!this.allowed(id)||typeof event!=="string"||!/^[a-f0-9]{32}$/.test(event))return;
            const state=await this.read(id);
            const row=state?.links?.find(t=>t.event===event&&Date.now()-t.at<7*86400000);
            if(row&&this.allowed(id))return {host:row.host,id:row.threadId};
        });
    }
    delegated(id,host,threadId,kind){
        if(!["question","done","failed"].includes(kind)||!this.allowed(id))return;
        if(this.watches.get(id)?.some(s=>s?.host===host&&s.threadId===threadId))return;
        this.serial(id,async()=>{
            const state=await this.read(id);
            if(!state?.sub||!this.allowed(id))return;
            const event=randomBytes(16).toString("hex");
            state.links=[...(state.links||[]),{event,host,threadId,at:Date.now()}].slice(-60);
            await this.secrets.store(this.key(id),JSON.stringify(state));
            if(this.allowed(id))await this.deliver(id,state,{kind,event});
        }).catch(()=>{});
    }
    notify(host,threadId,kind){
        if(!["question","done","failed"].includes(kind))return;
        for(const [id,slots] of this.watches){
            const slot=slots.findIndex(s=>s?.host===host&&s.threadId===threadId);
            if(slot<0)continue;
            this.serial(id,async()=>{
                const state=await this.read(id);
                if(!state?.sub||!this.allowed(id)||this.watches.get(id)!==slots)return;
                // Generate an opaque reference before delivery. A column can
                // change between submission, notification and a cold launch.
                const event=randomBytes(16).toString("hex");
                state.links=[...(state.links||[]),{event,host,threadId,at:Date.now()}].slice(-60);
                await this.secrets.store(this.key(id),JSON.stringify(state));
                await this.deliver(id,state,{kind,event});
            }).catch(()=>{});
        }
    }
    storage(id,level,now=Date.now()){
        return this.serial(id,async()=>{
            if(!this.allowed(id)||!this.secrets||![0,0.5,1,2].includes(level))return;
            const state=await this.read(id);
            if(!state?.sub||!this.allowed(id))return;
            const old=state.storage;
            if(level===0){
                if(!old)return;
                delete state.storage;
            }else{
                if(old?.level>=level&&now-old.at<86400000)return;
                const delivered=await this.deliver(id,state,{kind:level===2?"storageCritical":level===1?"storageLow":"storageGoal"});
                if(!delivered||!this.allowed(id))return;
                state.storage={level,at:now};
            }
            await this.secrets.store(this.key(id),JSON.stringify(state));
        });
    }
    async deliver(id,state,data){
        if(!state.sub||!this.allowed(id))return false;
        const sub=subscription(state.sub);
        const opts=await payload(data,sub,state.vapid);
        if(!this.allowed(id))return false;
        const res=await this.send(sub.endpoint,{...opts,redirect:"error",signal:AbortSignal.timeout(10000)});
        await res.body?.cancel();
        if([404,410].includes(res.status)){
            delete state.sub;
            await this.secrets.store(this.key(id),JSON.stringify(state));
        }
        return res.ok;
    }
}
module.exports={MobilePush,subscription,keys,payload};
