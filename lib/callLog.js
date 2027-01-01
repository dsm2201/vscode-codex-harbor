"use strict";
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto");
const keyOf=key=>createHash("sha256").update(key).digest("hex");
const endCommand=text=>typeof text==="string"&&text.length<=100&&
    /^(?:(?:хара?бор|harbou?r) )?(?:(?:завершить|заверши|закончить|закончи) (?:звонок|вызов|разговор)|положи трубку|продолжай без меня|отключись)$/u.test(
        text.toLowerCase().replace(/[.,!…]+/gu," ").trim().replace(/\s+/g," "));
function duration(ms){
    const t=Math.floor(Math.max(0,ms)/1000);
    return [Math.floor(t/3600),Math.floor(t/60)%60,t%60].map(n=>String(n).padStart(2,"0")).join(":");
}
function describe(event){
    const date=new Date(event.at).toLocaleString("ru-RU",{hour12:false});
    return event.ms==null?"Звонок начат · "+date:"Звонок окончен · "+date+" · "+duration(event.ms);
}
// Profile-local, presentation only. No audio, transcripts, call credentials or user input.
class CallLog{
    constructor(dir,notify=()=>{}){
        this.dir=dir&&path.join(dir,"calls");
        this.notify=notify;
        this.active=new Map();
    }
    file(k){return this.dir&&path.join(this.dir,keyOf(k)+".json");}
    read(k){
        if(!this.dir)return [];
        try{
            const r=JSON.parse(fs.readFileSync(this.file(k),"utf8"));
            return r.filter(e=>/^[a-f0-9-]{36}$/.test(e.id)&&Number.isSafeInteger(e.at)&&e.at>0&&
                (e.ms===null||Number.isSafeInteger(e.ms)&&e.ms>=0)).slice(-160);
        }catch{return [];}
    }
    mark(v,done=false){
        if(!this.dir||v.native||!v.key||done!==this.active.has(v))return;
        const now=Date.now(),start=this.active.get(v);
        if(done)this.active.delete(v);else this.active.set(v,now);
        const event={id:randomUUID(),at:now,ms:done?Math.max(0,now-start):null};
        const file=this.file(v.key),tmp=file+"."+event.id;
        try{
            fs.mkdirSync(this.dir,{recursive:true});
            const rows=this.read(v.key).slice(-159).concat(event);
            fs.writeFileSync(tmp,JSON.stringify(rows),{flag:"wx",mode:0o600});
            fs.renameSync(tmp,file);
            this.notify(v.key,rows);
        }catch{try{fs.unlinkSync(tmp);}catch{}}
    }
}
const millis=t=>t>1e11?t:t*1000;
const started=t=>t.startedAtMs??millis(t.startedAt);
const completed=t=>t.completedAtMs??(t.completedAt?millis(t.completedAt):started(t));
// Insert only into the viewer's copy. Do not write to Codex or alter pagination.
function project(turns,rows,latest,desktop=false){
    if(!Array.isArray(turns)||!rows?.length)return turns;
    const out=turns.map(t=>({...t,items:Array.isArray(t.items)?t.items.slice():t.items}));
    const sorted=out.filter(t=>Array.isArray(t.items)&&Number.isFinite(started(t)))
        .sort((a,b)=>started(a)-started(b));
    // Older servers omit dates. Keep notes on the newest page only.
    const fallback=latest&&!sorted.length&&out.find(t=>Array.isArray(t.items));
    for(const e of rows){
        const t=sorted.findLast(t=>started(t)<=e.at)||fallback;
        if(!t||!latest&&t===sorted.at(-1)&&completed(t)<e.at)continue;
        const id="harbor-call-"+e.id;
        if(!t.items.some(i=>i.id===id))t.items.push({id,type:desktop?"agentMessage":"harborCall",
            text:(desktop?"Harbor · ":"")+describe(e),phase:"commentary"});
    }
    return out;
}
module.exports={CallLog,endCommand,duration,describe,project};
