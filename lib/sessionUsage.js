"use strict";
// Read only the attached local rollout. A remote path never comes from a watch
// request. No prompts, replacement history or account metadata leave this process.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {usagePercent}=require("./deskActivity");
const pending=new Map();
const idPattern=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
async function resolveSession(file,key,home){
    if(!idPattern.test(key)||typeof file!=="string"||!path.isAbsolute(file))return;
    if(process.platform==="win32"){
        file=file.replace(/^\\\\\?\\(?=[a-z]:\\)/i,"");
        if(!/^[a-z]:\\/i.test(file))return;
    }
    const parts=path.normalize(file).split(path.sep);
    if(!/^rollout-[0-9T-]+-[\da-f-]{36}\.jsonl$/i.test(parts.at(-1))||
        !parts.at(-1).toLowerCase().endsWith("-"+key.toLowerCase()+".jsonl")||
        !/^\d{4}\/\d\d\/\d\d$/.test(parts.slice(-4,-1).join("/")))return;
    const root=parts.slice(0,-4).join(path.sep);
    for(const dir of [home,path.join(os.homedir(),".codex")]){
        if(!dir||!path.isAbsolute(dir))continue;
        // Codex can report either the profile path or the canonical path on
        // the destination volume. Resolve only the configured root first.
        const logical=path.join(dir,"sessions");
        const base=await fs.promises.realpath(logical).catch(()=>null);
        if(!base||path.relative(logical,root)&&path.relative(base,root))continue;
        const actual=await fs.promises.realpath(file);
        if(path.relative(base,actual)!==parts.slice(-4).join(path.sep))return;
        return actual;
    }
}
async function scan(file,key){
    const handle=await fs.promises.open(file,"r");
    try{
        const stat=await handle.stat();
        if(!stat.isFile()||!stat.size)return;
        let verified=false,last,prior,waiting,count=0,kind;
        const history=[];
        function line(bytes,cut){
            // The envelope can include an ordinal. Only inspect the start of
            // large items, which may contain a multi-megabyte image or summary.
            const head=bytes.toString("utf8",0,Math.min(bytes.length,320));
            const type=/^\{"timestamp":"[^"]+",(?:[a-zA-Z0-9"_]+:\d+,)?"type":"([^"]+)","payload":\{/.exec(head)?.[1];
            if(!verified){
                if(type!=="session_meta"||!bytes.toString("utf8",0,4096).includes('"id":"'+key+'"'))throw Error("identity");
                verified=true;return;
            }
            const event=type==="event_msg"&&/"payload":\{"type":"([^"]+)"/.exec(head)?.[1];
            if(type==="compacted"||event==="context_compacted"){
                if(waiting&&kind!==type)return;
                count++;
                waiting={before:last?.percent};kind=type;
                history.unshift(waiting);history.length=Math.min(3,history.length);
            }else if(event==="item_completed"||event==="task_complete"){
                prior=undefined;
            }else if(!cut&&event==="token_count"){
                let i;
                try{i=JSON.parse(bytes.toString("utf8")).payload.info;}catch{return;}
                const window=i?.model_context_window,tokens=i?.last_token_usage?.total_tokens;
                const pct=usagePercent({last:{totalTokens:tokens},modelContextWindow:window});
                if(pct===undefined)return;
                const percent=Math.round(tokens*1000/window)/10;
                if(waiting){
                    // Some local compactors record their own small request
                    // immediately before the marker. It is not the chat size.
                    if(last?.window!==window)waiting.before=undefined;
                    else if(last.percent<percent&&prior?.window===window&&prior.percent>=percent)
                        waiting.before=prior.percent;
                    waiting.after=percent;waiting=undefined;prior=undefined;
                }else prior=last;
                last={pct,percent,window};
            }
        }
        // Snapshot the initial size. Ignore an unfinished trailing record and
        // cap retained bytes per line regardless of the total conversation size.
        const block=Buffer.allocUnsafe(256*1024),prefix=Buffer.allocUnsafe(64*1024);
        let size=0,cut=false;
        for(let pos=0;pos<stat.size;){
            const {bytesRead:n}=await handle.read(block,0,Math.min(block.length,stat.size-pos),pos);
            if(!n)return;
            pos+=n;
            for(let at=0;at<n;){
                const nl=block.indexOf(10,at);
                const end=nl<0||nl>=n?n:nl;
                const take=Math.min(end-at,prefix.length-size);
                if(take)block.copy(prefix,size,at,at+take);
                if(take<end-at)cut=true;
                size+=take;
                if(end<n){
                    if(size)line(prefix.subarray(0,size),cut);
                    size=0;cut=false;
                }
                at=end+1;
            }
        }
        if(verified&&(count||last))return {contextPercent:waiting?undefined:last?.pct,compaction:{count,history,streak:0}};
    }finally{await handle.close();}
}
async function readUsage(file,key,profile){
    try{
        const actual=await resolveSession(file,key,profile);
        if(!actual)return;
        if(!pending.has(actual))pending.set(actual,scan(actual,key).finally(()=>pending.delete(actual)));
        return await pending.get(actual);
    }catch{return;}
}
module.exports={readUsage};
