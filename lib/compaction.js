"use strict";

// All history here is per source journal. The client receives only counts and
// percentages. Do not retain prompts, compaction summaries or cumulative usage.
const validId=s=>typeof s==="string"&&s.length>0&&s.length<=160;
const percent=n=>Number.isInteger(n)&&n>=0&&n<=999;
function initialize(d){
    if(d.compaction?.version!==1||!Array.isArray(d.compaction.history)){
        // Older versions latched high even on item/started. Never inherit that decision.
        d.compaction={version:1,count:0,history:[]};
        d.high=false;
    }
    return d.compaction;
}
function streak(d){
    const c=d.compaction;
    if(!d.threshold||d.threshold===100||!c||c.open)return 0;
    let count=0;
    for(const r of c.history.slice(0,2)){
        if(r.broken||!r.window||r.window!==c.last?.window||!percent(r.before)||!percent(r.after)||
            r.after>r.before||r.after<d.threshold)break;
        count++;
    }
    return count;
}
function shouldMove(d){
    const c=d.compaction;
    return !!(d.threshold&&c?.version===1&&(
        d.status==="лимит контекста"&&c.exhausted===true||
        d.status==="готово"&&c.history[0]?.turn===d.turn&&streak(d)===2));
}
function summary(d){
    const c=initialize(d);
    return {count:c.count,streak:streak(d),exhausted:!!c.exhausted,
        history:c.history.map(({before,after})=>({before,after}))};
}
function begin(d,turn){
    const c=initialize(d);
    d.high=false;
    delete c.exhausted;
    if(c.open&&c.open.turn!==turn){
        if(c.history[0])c.history[0].broken=true;
        delete c.open;
    }
    if(c.history[0]?.turn!==turn)delete c.refine;
}
function resetSeries(d){
    const c=initialize(d);
    if(c.history[0])c.history[0].broken=true;
    delete c.last;delete c.refine;delete c.open;delete c.exhausted;
    d.high=false;
}
function sample(d,turn,value,window,tokens){
    const c=initialize(d),r=c.history[0];
    const m={value,window,tokens};
    c.last=m;
    if(c.open){
        // Codex can recalculate usage BEFORE item/completed.
        if(c.open.turn===turn&&(!c.open.before||c.open.before.window!==window||
            c.open.before.tokens!==tokens))c.open.reading=m;
        return false;
    }
    if(!r)return false;
    if(c.refine&&r.turn===turn){
        // Other builds send the new reading AFTER completion. An immediate
        // lower measurement supersedes the estimate made during compaction.
        delete c.refine;
        if(r.window&&r.window!==window)r.broken=true;
        else if(r.after!=null)r.after=Math.min(r.after,value);
        // A repeated pre-compaction snapshot is not a new measurement.
        else if(!percent(r.before)||tokens<r.beforeTokens||value<r.before)r.after=value;
        else r.broken=true;
        return true;
    }
    if(!r.broken&&(window!==r.window||value<d.threshold&&r.after>=d.threshold)){
        r.broken=true;
        return true;
    }
    return false;
}
function record(d,method,p){
    const c=initialize(d),turn=p.turnId||d.turn,item=p.item;
    const legacy=method==="thread/compacted";
    if(!validId(turn)||!legacy&&(!validId(item?.id)||item.type!=="contextCompaction"))return false;
    const id=legacy?c.open?.id:item.id,unique=id&&JSON.stringify([turn,id]);
    const previous=c.history[0];
    if(unique&&c.seen?.includes(unique))return false;
    if(method==="item/started"){
        if(c.open?.id===id)return false;
        if(c.open&&previous)previous.broken=true;
        c.open={turn,id,before:c.last};
        delete c.refine;
        return true;
    }
    if(!legacy&&method!=="item/completed")return false;
    if(c.open&&(c.open.turn!==turn||c.open.id!==id))return false;
    if(item?.error||item?.status&&item.status!=="completed"){
        delete c.open;
        if(previous)previous.broken=true;
        return true;
    }
    // The deprecated event lacks an item ID. Count a paired modern + legacy
    // notification once, including when a client joined during the operation.
    if(!c.open&&previous?.turn===turn){
        if(legacy)return false;
        if(previous.legacy){
            delete previous.legacy;
            c.seen=[...(c.seen||[]),unique].slice(-32);
            return true;
        }
    }
    const before=c.open?c.open.before:c.last,post=c.open?.reading;
    const r={turn,before:before?.value,beforeTokens:before?.tokens,window:before?.window};
    if(post&&(!before||post.window===before.window))r.after=post.value;
    if(post&&before&&post.window!==before.window)r.broken=true;
    if(!id)r.legacy=true;
    else c.seen=[...(c.seen||[]),unique].slice(-32);
    c.count++;
    c.history=[r,...c.history].slice(0,3);
    c.refine=true;
    delete c.open;
    return true;
}
function isExhaustion(turn){
    return turn?.status==="failed"&&turn.error?.codexErrorInfo==="contextWindowExceeded"&&turn.error?.willRetry!==true;
}
function finish(d,turn){
    const c=initialize(d);
    if(c.open||turn?.status!=="completed"){
        if(c.history[0])c.history[0].broken=true;
        delete c.open;delete c.refine;
    }
    c.exhausted=isExhaustion(turn);
    return c.exhausted;
}
module.exports={initialize,begin,resetSeries,sample,record,finish,summary,shouldMove,isExhaustion};
