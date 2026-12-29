"use strict";
const path=require("node:path"),fs=require("node:fs"),os=require("node:os"),crypto=require("node:crypto");
const {peer,load,save}=require("./model");
const {samePath}=require("./windows");
const {localProcess,remoteProcess,switchFile,inboundProfile,pinFile}=require("./transport");
const {rpcTest}=require("./check");
const {reason,redactLabel,windowsOf}=require("./diagnose");
const switchRoot=path.dirname(path.dirname(switchFile));
const digest=x=>crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,24);
const within=(ts,now,ms)=>Number.isFinite(ts)&&ts<=now+2000&&now-ts<ms;
const get=(dir,file)=>load(path.join(dir,file+".json"),null);
// Local browser preference. The launcher and the account switcher never consume these choices.
function signInDevices(root) {
    const saved=get(root,"signin-devices");
    if(saved===null)return {};
    if(!saved||saved.version!==1||!saved.profiles||typeof saved.profiles!=="object"||Array.isArray(saved.profiles)
        ||Object.entries(saved.profiles).some(([k,v])=>!/^[a-f0-9]{24}$/.test(k)||typeof v!=="string"||
            !/^[\p{L}\d][\p{L}\d ._()\-]{0,47}$/u.test(v)))throw Error("Invalid sign-in preferences");
    return saved.profiles;
}
function setSignInDevice(root,state,key,peerKey) {
    const local=state.targets.find(t=>t.key===key&&t.local&&t.account);
    if(!local||!/^[a-f0-9]{24}$/.test(key))throw Error("Unknown profile");
    const profiles=signInDevices(root);
    if(peerKey===null)delete profiles[key];
    else {
        const peer=state.targets.find(t=>!t.local&&t.key===peerKey);
        if(!peer)throw Error("Unknown device");
        profiles[key]=peer.profile;
    }
    save(path.join(root,"signin-devices.json"),{version:1,profiles});
}
function runtime(dir,now) {
    // Match the exact VS Code extension host. Never treat a preference as a confirmed identity.
    if(!dir)return {};
    // A previous crash can leave an incomplete runtime hint. Never infer a login failure from it.
    const hint=file=>{try{return get(dir,file);}catch{return null;}};
    const l=hint("launcher");
    if(!l?.runtimeId||!within(l.updatedAt,now,15000))return {};
    const owned=file=>{const x=hint(file);return x?.runtimeId===l.runtimeId?x:null;};
    const current=owned("current-account");
    const active=current&&l.accountId===current.accountId?current.accountId:undefined;
    const queued=owned("switch-request"),last=owned("switch-result"),progress=owned("switch-progress");
    const waiting=queued||(progress&&progress.requestId!==last?.requestId&&within(progress.updatedAt,now,90000)?progress:null);
    const failed=!waiting&&last?.success===false?last:null;
    const incident=l.authFailure;
    const failure=incident?.accountId&&(!l.accountId||l.accountId===incident.accountId)
        &&["login","expired","revoked"].includes(incident.issue)
        &&within(incident.at,now,86400000)&&incident.at>=l.startedAt?incident:null;
    return {active,busy:l.activeTurns===true,waiting:waiting?.accountId,
        failure,
        failed:failed?.accountId,failedAt:failed?.completedAt,failedReason:failed&&reason(failed.error,"switchFailed"),
        error:l.error?reason(l.error,"switchFailed"):null};
}
function lastQuota(cache,a) {
    // Match the switcher's documented-on-disk cache index. Never read credentials.
    const key=crypto.createHash("sha1").update(a.id+"|"+a.codexHome).digest("hex");
    const entry=cache?.version===1&&cache.entries?.[key];
    return entry?.checkedAt?{at:entry.checkedAt,windows:windowsOf(entry.result)}:null;
}
function snapshot({root,cli,ext,host=process.pid,store=switchRoot,now=Date.now(),cachePath=path.join(os.tmpdir(),"codex-account-profiles","quota-cache-v1.json")}) {
    const saved=get(root,"environment"),record=get(root,"rollback");
    const same=saved?.self?.machine===os.hostname()&&saved.self.user===os.userInfo().username;
    const name=same?peer(saved.self).name:os.hostname();
    const versions=path.resolve(root,"versions");
    const file=record?.file;
    const valid=file&&path.isAbsolute(file)&&path.basename(file)==="CodexHandoff.exe"&&samePath(path.resolve(path.dirname(file),".."),versions)&&fs.existsSync(file);
    const config=valid?get(path.dirname(file),"config"):null;
    const notices=[],runtimeLabels={};
    if(valid&&samePath(cli,file)){
        const labels=new Map([["local",name]]);
        for(const remote of config?.remotes||[])labels.set(require("./panelRoutes").hostKey(remote),remote.name);
        notices.push(...require("./diagnose").runtimeIssues(path.dirname(file),now,(issue,key,version)=>{
            const label=labels.get(key);
            if(label)(runtimeLabels[issue]??=[]).push([label,version].filter(Boolean).join(" · "));
        }));
    }
    if(!ext)notices.push("noCodex");
    if(record&&!config)notices.push("broken");
    else if(record&&!samePath(cli,file))notices.push("conflict");
    else if(!record)notices.push("setup");
    const applied=!!config&&samePath(cli,file);
    const mode=config?.mode||(same?saved.self.mode:"auto");
    const registry=mode==="direct"?null:get(store,"accounts");
    const useSwitch=mode==="switcher"||(mode==="auto"&&!!registry);
    const accounts=useSwitch?(registry?.accounts||[]).filter(a=>a.enabled&&a.id&&typeof a.codexHome==="string"&&a.codexHome):[];
    const inbound=mode==="direct"?{}:inboundProfile(root,store,accounts);
    if((inbound.pinned||accounts.length)&&!inbound.profile)notices.push("sshProfile");
    const live=useSwitch?runtime(path.join(store,"runtime","host-"+host),now):{};
    let cache;
    if(useSwitch)try {cache=load(cachePath,null);}catch{/* Optional hint, not an authority. */}
    if(useSwitch&&!accounts.length)notices.push("noProfiles");
    if(live.error)notices.push(live.error);
    const targets=[];
    let devices={};
    if(useSwitch)try{devices=signInDevices(root);}catch{notices.push("broken");}
    for (const a of accounts) {
        const profile=redactLabel(a.name)||"Profile "+(targets.length+1);
        const key=digest(["local",a.id,a.codexHome,a.email]);
        targets.push({key,local:true,profile,signInOn:devices[key],
            inbound:inbound.profile===a,pinned:inbound.pinned&&inbound.profile===a,
            active:live.active===a.id,waiting:live.waiting===a.id,
            interrupted:live.failure?.accountId===a.id,
            failure:live.failure?.accountId===a.id?{issue:live.failure.issue,at:live.failure.at}:
                live.failed===a.id?{issue:live.failedReason==="timeout"?"switchTimeout":live.failedReason,at:live.failedAt}:null,
            cache:lastQuota(cache,a),account:a,ext});
    }
    if(!useSwitch)targets.push({key:"direct",local:true,ext});
    const peers=config?.remotes||(same?saved.peers:[])||[];
    for (const item of peers) {
        const remote=peer(item);
        if(remote.enabled)targets.push({key:digest(["remote",remote]),local:false,remote,profile:remote.name,
            matchProfile(email){
                if(!email.trim())return;
                const matches=targets.filter(t=>t.local&&typeof t.account?.email==="string"&&
                    t.account.email.trim().toLowerCase()===email.trim().toLowerCase());
                if(matches.length===1)return {key:matches[0].key,label:matches[0].profile};
            }});
    }
    return {name,notices,runtimeLabels,targets,applied,busy:live.busy,switcher:useSwitch,pinned:!!inbound.pinned};
}
function chooseInbound(root,snapshot,key,result,now=Date.now()) {
    if(key===null&&snapshot.pinned){
        fs.unlinkSync(pinFile(root));
        return;
    }
    const target=snapshot.targets.find(t=>t.local&&t.account&&t.key===key);
    const id=target?.account?.id;
    if(typeof id!=="string"||!id.trim()||snapshot.targets.filter(t=>t.account?.id===id).length!==1
        ||!result?.ok||!result.login||!result.catalog||!result.usage||row(target,result,false,now).issue!=="ok")
        throw Error("HANDOFF_PIN");
    save(pinFile(root),{accountId:id});
}
async function probe(target,root,signal) {
    const {local,account,ext,remote}=target;
    const fail=issue=>({issue,at:Date.now()});
    if(signal?.aborted)return fail("cancelled");
    try {
        if(local&&!ext)return fail("noCodex");
        if(account&&(!path.isAbsolute(account.codexHome)||/^[/\\]{2}/.test(account.codexHome)||!fs.existsSync(account.codexHome)))return fail("noProfiles");
        const child=local?localProcess({extensionRoot:ext,mode:account?"switcher":"direct"},["app-server"],
            {probe:true,probeHome:account?.codexHome}):remoteProcess(remote,path.join(root,"pinned"));
        let match;
        const result=await rpcTest(child,{local},30000,{deep:true,email:typeof account?.email==="string"?account.email:null,signal,
            labelFor(email){match=target.matchProfile?.(email);return match?.label;}});
        if(!local&&result.ok&&match)result.matchKey=match.key;
        return result;
    }catch(e){return fail(reason(e.message,local?"unavailable":"ssh"));}
}
// Only allowlisted fields leave the extension host. Cached data cannot turn an error into a success.
function row(target,result,running,now=Date.now(),ttl=60000) {
    const {key,profile,local,active,waiting,cache,failure}=target;
    const cacheValid=within(cache?.at,now,30*86400000);
    const recent=within(result?.at,now,5*60000);
    let issue=result?.issue||(!result?"unchecked":recent?"ok":"stale");
    if(!result&&cacheValid)issue=within(cache.at,now,ttl)?"cached":"stale";
    if(failure&&(!result||result.at<failure.at))issue=failure.issue;
    if(waiting)issue="queued";
    const fallback=cacheValid&&!result&&!failure;
    const windows=result?.windows|| (fallback?cache.windows:[]);
    return {key,profile,local,active:!!active,waiting:!!waiting,issue,running,
        signInOn:local?target.signInOn:undefined,
        inbound:!!target.inbound,pinned:!!target.pinned,
        at:result?.at||(failure?.at)||(fallback?cache.at:undefined),windows,
        cached:!!fallback,loginLabel:result?.loginLabel,rpc:!!result?.rpc,login:!!result?.login,
        catalog:!!result?.catalog,usage:!!result?.usage,checked:!!result};
}
const neutral=["unchecked","cached","stale","queued","setup","noUsage","cancelled"];
// Advice only. No account changes, task replays or file transfers between hosts.
function availablePeers(rows,results){
    for(const local of rows.filter(r=>r.local&&!r.running&&["expired","revoked","login"].includes(r.issue))){
        local.available=rows.filter(r=>!r.local&&r.issue==="ok"&&!r.running&&r.login&&r.catalog&&r.usage&&
            results.get(r.key)?.matchKey===local.key).map(r=>r.profile);
    }
}
function summarize(rows,notices) {
    const codes=[...notices,...rows.map(x=>x.issue)];
    const issues=codes.filter(x=>x!=="ok"&&!neutral.includes(x));
    return {issues,good:rows.filter(r=>r.issue==="ok"&&!r.running).length,total:rows.length};
}
module.exports={snapshot,runtime,row,probe,summarize,lastQuota,neutral,chooseInbound,availablePeers,setSignInDevice};
