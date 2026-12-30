"use strict";
// Convert external errors to a finite set of codes. Never send raw RPC payloads to a webview.
function reason(raw, fallback="unavailable") {
    const s=String(raw||"").slice(0,8192);
    for(const [key,re] of [
        ["wrongHost",/HANDOFF_MACHINE|HANDOFF_USER/i],
        ["desktopUpdate",/HANDOFF_DESKTOP_UPDATE/],
        ["desktopSession",/HANDOFF_DESKTOP_(LOGIN|MULTIPLE|FAILED|PROFILE)/],
        ["sshProfile",/HANDOFF_PIN/i],
        ["noProfiles",/HANDOFF_SWITCHER/i],
        ["codexRecovery",/HANDOFF_COOLDOWN/],
        ["noCodex",/HANDOFF_CODEX/i],
        ["hostKey",/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key|Host key verification failed|No .*host key is known|запись ключа хоста/i],
        ["sshKey",/Permission denied \(publickey|sign_and_send_pubkey|no such identity|identity file .*not accessible/i],
        ["dns",/could not resolve|getaddrinfo|ENOTFOUND/i],
        ["offline",/connection refused|connection timed out|EHOSTUNREACH|network is unreachable|no route to host/i],
        ["revoked",/refresh_token_(reused|revoked|invalidated)|token.{0,48}(revoked|already been used|reuse detected|invalidated)|session.{0,12}revoked/i],
        ["expired",/token_expired|expired.{0,20}token|token.{0,25}expired/i],
        ["denied",/\b403\b|forbidden/i],
        ["limited",/\b429\b|too many requests|usage limit reached/i],
        ["login",/\b401\b|unauthorized|invalid_grant|not logged in|please (?:log|sign) in|authentication required|refresh[_ ]token.{0,32}(?:empty|missing)|(?:empty|missing).{0,32}refresh[_ ]token/i],
        ["timeout",/timeout|timed out|ETIMEDOUT/i],
        ["network",/failed to fetch|connection reset|failed to connect|ENETUNREACH|error sending request|\b50[0234]\b/i]
    ]) if(re.test(s))return key;
    return fallback;
}
function redactLabel(name) {
    const text=String(name||"").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,"").trim();
    if(text.includes("@"))return text.slice(0,2)+"•••@•••";
    return text.slice(0,48);
}
function windowsOf(result){
    const r=result?.rateLimits;
    return [r?.primary,r?.secondary]
        .filter(x=>Number.isFinite(x?.usedPercent)&&x.usedPercent>=0&&x.usedPercent<=100)
        .map(x=>({remaining:Math.round((100-x.usedPercent)*10)/10,
            minutes:Number.isFinite(x.windowDurationMins)?x.windowDurationMins:null,
            reset:Number.isFinite(x.resetsAt)&&x.resetsAt>0&&x.resetsAt<1e11?x.resetsAt*1000:null}));
}
function failure(stage,raw,local) {
    return reason(raw,["unavailable",local?"unavailable":"ssh","account","catalog","usage"][stage]);
}
const states={missing:"codexFiles",blocked:"codexBlocked",waiting:"codexWaiting",failed:"codexRecovery",legacy:"codexLegacy"};
function runtimeReport(dir,host,info){
    if(!/^(local|[0-9a-f]{20})$/.test(host)||!info)return;
    try{
        const file=require("node:path").join(dir,"desk-runtime",host+".json");
        if(["ready","updating"].includes(info.state)||Object.hasOwn(states,info.state)){
            const number=value=>typeof value==="string"&&/^\d+(?:\.\d+)+(?:-[\w.-]+)?$/.test(value)?value.slice(0,80):undefined;
            const upgrade=info.upgrade;
            const status=["waiting","failed"].includes(upgrade?.state)?upgrade.state:undefined;
            require("./model").save(file,{at:Date.now(),state:info.state,version:number(info.version),cli:number(info.cli),
                harbor:number(info.harbor),upgrade:status,target:number(upgrade?.target)});
        }
    }catch{}
}
function runtimeIssues(dir,now,report=()=>{}){
    const fs=require("node:fs"),path=require("node:path"),issues=new Set();
    const folder=path.join(dir,"desk-runtime");
    try{
        for(const name of fs.readdirSync(folder)){
            if(!/^(local|[0-9a-f]{20})\.json$/.test(name))continue;
            let r;
            try{r=require("./model").load(path.join(folder,name),null);}catch{continue;}
            if(r?.at<=now&&now-r.at<120000&&["waiting","failed"].includes(r.upgrade)){
                const key=r.upgrade==="waiting"?"harborWaiting":"harborFailed";
                issues.add(key);
                const clean=v=>/^\d+\.\d+\.\d+$/.test(v)?v:"?";
                report(key,name.slice(0,-5),clean(r.harbor)+" → "+clean(r.target));
            }
            if(r?.at<=now&&now-r.at<120000&&typeof r.state==="string"&&Object.hasOwn(states,r.state)){
                const issue=states[r.state];
                issues.add(issue);
                report(issue,name.slice(0,-5),/^\d+(?:\.\d+){1,4}$/.test(r.version)?r.version:null);
            }
        }
    }catch{}
    return [...issues];
}
module.exports={runtimeReport,runtimeIssues,reason,redactLabel,windowsOf,failure};
