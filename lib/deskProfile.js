"use strict";
const fs=require("node:fs"),path=require("node:path");
const {setTimeout:delay}=require("node:timers/promises");
const {load}=require("./model");

// The switcher publishes a decision per extension host, even for an empty
// preference. A recycled PID or a delayed activation is not a decision.
function readWindowProfile(store,env=process.env,now=Date.now()){
    const pid=env.CODEX_ACCOUNT_PROFILES_HOST_PID,started=Number(env.CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT);
    if(!/^[1-9]\d{0,9}$/.test(String(pid))||!Number.isFinite(started)||started<=0||started>now)return;
    let s,registry;
    try{
        s=load(path.join(store,"runtime","host-"+pid,"host-selection.json"),null);
        registry=load(path.join(store,"accounts.json"),null);
    }catch{return;}
    if(!s||s.hostPid!==Number(pid)||!Number.isFinite(s.writtenAt)||s.writtenAt<started||s.writtenAt>now)return;
    if(!Array.isArray(registry?.accounts))return;
    const entries=registry.accounts.filter(a=>a?.enabled!==false&&a?.id&&typeof a.codexHome==="string"&&
        path.isAbsolute(a.codexHome)&&fs.existsSync(a.codexHome));
    // Mirror native-registry and the native launcher's explicit "no preference".
    const id=s.accountId===undefined?(registry.forcedAccountId||entries[0]?.id):s.accountId;
    if(typeof id!=="string"||!id.trim())return;
    const matches=entries.filter(a=>a.id===id);
    if(matches.length!==1||matches[0].importStatus==="needsLogin")return;
    const p=matches[0];
    return {id,home:p.codexHome,email:typeof p.email==="string"?p.email.trim().toLowerCase():""};
}
const unavailable="Профиль окна пока недоступен. Обновите список или проверьте выбор в разделе «Аккаунты».";
async function waitForProfile(read,ms=6500){
    const end=performance.now()+ms;
    do{
        const profile=read();
        if(profile)return profile;
        const remaining=end-performance.now();
        if(remaining<=0)throw Error(unavailable);
        await delay(Math.min(75,remaining));
    }while(true);
}
function sameProfile(a,b){
    return !!a&&!!b&&a.id===b.id&&a.home===b.home&&a.email===b.email;
}
function confirmAccount(profile,account){
    if(!account||profile.email&&String(account.email||"").trim().toLowerCase()!==profile.email)
        throw Error("Аккаунт Codex не совпадает с выбранным профилем. Проверьте вход на этом ПК.");
}

// The editor can change its selection while a turn is running. Leave the old
// client attached until it is idle. No turn, tool or approval is replayed.
function profileChanges({read,current,idle,open,retire,prepare,commit}){
    let switching,failed,when=0;
    async function apply(target){
        const old=current();
        if(!idle(old))throw Error("Дождитесь завершения текущего запроса перед сменой локального профиля.");
        const candidate=open(target);
        let installed=false;
        try{
            await prepare(old,candidate);
            if(candidate.dead||current()!==old||!idle(old)||!sameProfile(target,read()))
                throw Error("Профиль или состояние чата изменились. Проверьте активный аккаунт.");
            commit(candidate);
            installed=true;
            retire(old);
        }finally{if(!installed)retire(candidate);}
    }
    function sync(background=false){
        if(switching)return switching;
        const target=read();
        if(!target){
            // A foreground request may coincide with publication of the window selection.
            // Never guess a default account, or retry a turn already sent to Codex.
            if(background)return;
            switching=waitForProfile(read,600).then(next=>{
                if(!sameProfile(next,current()?.profile))return apply(next);
            }).finally(()=>{switching=null;});
            return switching;
        }
        if(sameProfile(target,current()?.profile)){failed=null;return;}
        if(background&&(!idle(current())||sameProfile(failed,target)&&Date.now()-when<30000))return;
        switching=apply(target).catch(e=>{failed=target;when=Date.now();throw e;}).finally(()=>{switching=null;});
        return switching;
    }
    return {sync,active:()=>switching};
}
function windowIdentity(){
    return {CODEX_ACCOUNT_PROFILES_HOST_PID:String(process.pid),
        CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:Math.floor(Date.now()-1000*process.uptime())};
}
module.exports={windowIdentity,readWindowProfile,waitForProfile,confirmAccount,sameProfile,profileChanges,unavailable};
