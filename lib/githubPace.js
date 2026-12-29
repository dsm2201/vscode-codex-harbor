"use strict";
// Shared by both Task Scheduler jobs and the VS Code onboarding command.
// Store timestamps and counters only. A timeout is never a reason to repeat a write.
const fs=require("node:fs"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {load,save}=require("./model");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const delayed=(reason,retryAt)=>Object.assign(Error(reason),{retryAt});
function limit(status,headers,message="",now=Date.now()){
    const header=k=>headers?.get?.(k)??headers?.[k];
    const retry=header("retry-after"),zero=String(header("x-ratelimit-remaining"))==="0";
    const create=/too many repositories|repository creation (?:has been )?rate limited/i.test(message);
    const throttled=status===429||([403,422].includes(status)&&
        (create||zero||!!retry||/rate limit|abuse detection|temporarily blocked|secondary limit/i.test(message)));
    const reset=Number(header("x-ratelimit-reset"))*1000;
    const after=retry&&(/^\d+$/.test(retry)?now+Number(retry)*1000:Date.parse(retry));
    if(!throttled&&!(status>=200&&status<300&&zero))return;
    const until=Math.max(zero&&Number.isFinite(reset)?reset:0,Number.isFinite(after)?after:0);
    return {reason:create?"github-create-limit":"github-rate-limit",until:until>now?until+1000:0};
}
function response(status,headers,message,now){
    const info=limit(status,headers,message,now);
    if(status>=400)throw Object.assign(Error(info?.reason||"github-"+status),{limit:info});
    return info;
}
function gitFailure(stderr){
    const s=String(stderr||"").slice(0,8192);
    const status=Number(/(?:error:|HTTP(?:\/\d(?:\.\d)?)?)\s*(429|403)\b/i.exec(s)?.[1]);
    if(status||/rate limit exceeded|too many requests/i.test(s))response(status||429,null,s);
}
// An old lock is reclaimed only if its owner is gone. A competing reaper
// can only remove the exact stale ticket it observed, never a new ticket.
async function acquire(root,clock,wait){
    const dir=path.join(root,"github-pace.lock"),file=path.join(dir,process.pid+"-"+randomUUID());
    const start=clock();
    for(;;){
        try{
            fs.mkdirSync(dir);
            fs.writeFileSync(file,"",{flag:"wx",mode:0o600});
            return ()=>{fs.unlinkSync(file);fs.rmdirSync(dir);};
        }catch(e){if(e.code!=="EEXIST")throw e;}
        try{
            const names=fs.readdirSync(dir);
            if(clock()-fs.statSync(dir).mtimeMs>180000){
                if(names.length===1&&/^[1-9]\d*-[\da-f-]{36}$/.test(names[0])){
                    try{process.kill(Number(names[0].split("-")[0]),0);}
                    catch(e){if(e.code==="ESRCH")fs.unlinkSync(path.join(dir,names[0]));}
                }
                if(names.length<=1)try{fs.rmdirSync(dir);}catch{}
            }
        }catch(e){if(!["ENOENT","EPERM","EACCES"].includes(e.code))throw e;}
        if(clock()-start>18000)throw delayed("github-busy",clock()+30000);
        await wait(125);
    }
}
function slot(now,host){
    if(!host)return now;
    const index=[...String(host)].reduce((n,c)=>(n+c.charCodeAt(0))%3,0);
    const offset=index*1100;
    return Math.ceil((now-offset)/3300)*3300+offset;
}
async function pace(root,kind,fn,{clock=Date.now,wait=sleep,host}={}){
    fs.mkdirSync(root,{recursive:true});
    const file=path.join(root,"github-pace.json"),release=await acquire(root,clock,wait);
    try{
        const s=load(file,{});
        if(host===undefined)host=load(path.join(root,"managed-v1","status.json"),{}).host;
        const now=clock();
        if(s.retryAt>now)throw delayed("github-rate-limit",s.retryAt);
        if(kind==="create"&&s.createAt>now)throw delayed("github-create-limit",s.createAt);
        const start=slot(Math.max(now,s.nextAt||0),host);
        if(start-now>8000)throw delayed("github-busy",start);
        if(start>now)await wait(start-now);
        const sent=clock();
        s.nextAt=sent+1500;
        if(kind==="create")s.createAt=sent+60000;
        save(file,s);
        function pause(info){
            if(!info)return;
            const only=info.reason==="github-create-limit",key=only?"createAt":"retryAt";
            const n=clock();
            if(n-(s.lastLimit||0)>3600000)s.failures=0;
            s.lastLimit=n;s.failures=Math.min(7,(s.failures||0)+1);
            const fallback=only?3600000:60000*2**(s.failures-1);
            s[key]=Math.max(s[key]||0,info.until||n+fallback);
            save(file,s);
            return s[key];
        }
        try{return await fn(pause);}
        catch(error){
            if(error.limit)error.retryAt=pause(error.limit);
            throw error;
        }
    }finally{release();}
}
module.exports={pace,limit,response,gitFailure,slot};
