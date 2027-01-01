"use strict";
const path=require("node:path"),{randomUUID}=require("node:crypto");
const {load,save}=require("./model");
const {latest}=require("./releases");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const waiting=new Set(["waiting","installing","installed","reload","reloading"]);
const finished=new Set(["current","updated","dirty","busy","failed","changed","expired","invalid","rate","network"]);
const version=v=>typeof v==="string"&&/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(v);
function order(hosts,ids){
    const rank=h=>h.spec.local?Infinity:ids.includes(h.spec.id)?ids.indexOf(h.spec.id):ids.length;
    return hosts.slice().sort((a,b)=>rank(a)-rank(b));
}
// The client cannot choose a release, a host, a file or a VS Code command.
// The gateway pins one public version. Each editor verifies its own download.
class MobileUpdates{
    constructor(workers,dir,service={latest,sleep}){
        this.workers=workers;this.service=service;
        this.file=path.join(dir,"updates-"+workers.m.bound+".json");
        const pref=load(path.join(dir,"update-order.json"),null);
        this.hosts=order(workers.hosts,Array.isArray(pref)?pref:[]);
        this.run=load(this.file,null);
        // After a gateway restart no operation is replayed. A reloading
        // final window can still prove activation on the next status read.
        if(this.run?.running){
            for(const r of this.run.rows)if(!finished.has(r.state)&&r.state!=="unavailable")
                r.state=["reloading","reload"].includes(r.state)?"verify":"interrupted";
            this.run.running=false;
            this.persist();
        }
    }
    persist(){save(this.file,this.run);}
    view(){
        const r=this.run;
        return {running:!!r?.running,target:r?.target,error:r?.error,at:r?.at,
            rows:this.hosts.map(h=>{
                const id=h.spec.id,s=r?.rows.find(x=>x.id===id);
                return {id,name:h.spec.name,local:!!h.spec.local,state:s?.state||"ready",version:s?.version};
            })};
    }
    async read(){
        const run=this.run;
        if(!run?.running&&!this.verifying&&run?.rows.some(x=>x.state==="verify")){
            this.verifying=true;
            try{
                for(const row of run.rows.filter(x=>x.state==="verify")){
                    const h=this.hosts.find(h=>h.spec.id===row.id);
                    if(!h||this.workers.paused||this.workers.changing)continue;
                    let reply;
                    try{reply=await this.rpc(h,row,"status");}catch{}
                    if(this.run!==run)break;
                    if(reply?.state==="updated"&&reply.version===run.target){
                        row.state="updated";row.version=reply.version;
                    }else if(Date.now()-run.at>900000)row.state="unconfirmed";
                    this.persist();
                }
            }finally{this.verifying=false;}
        }
        return this.view();
    }
    start(valid){
        const w=this.workers;
        if(this.run?.running||this.pending)return this.view();
        if(!w.file||!valid()||w.m.mode!=="trusted"||w.paused||w.changing||w.busy()||this.verifying)
            throw Error("busy");
        this.run={at:Date.now(),running:true,rows:this.hosts.map(h=>({id:h.spec.id,key:randomUUID(),state:"pending"}))};
        this.persist();
        w.active++;w.updating=true;
        this.pending=this.execute(valid).catch(e=>{
            this.run.error=["rate","network","invalid"].includes(e?.reason)?e.reason:"failed";
        }).finally(()=>{
            this.run.running=false;
            w.active--;w.updating=false;
            this.pending=null;
            for(const r of this.run.rows)if(r.state==="pending")r.state="skipped";
            this.persist();
        });
        this.pending.catch(()=>{});
        return this.view();
    }
    async rpc(h,row,op,valid=()=>true){
        if(!h.spec.durable)return {state:"unsupported"};
        h.touched=Date.now();
        try{await h.bridge.open();}catch(e){if(op==="start")return {state:"unavailable"};throw e;}
        if(!valid()||this.workers.changing||this.workers.paused||this.workers.voice?.current)throw Error("interrupted");
        return h.bridge.call("handoff/windowUpdate",{id:row.key,target:this.run.target,op},op==="reload"?15500:6500);
    }
    async execute(valid){
        const candidate=await this.service.latest("0.0.0");
        if(!version(candidate?.version))throw Error("invalid");
        this.run.target=candidate.version;
        this.persist();
        for(const [i,h] of this.hosts.entries()){
            if(!valid()||this.workers.changing||this.workers.paused||this.workers.voice?.current)break;
            const row=this.run.rows[i];
            row.state="connecting";this.persist();
            await this.update(h,row,valid);
            this.persist();
            // An uncertain installation or reload must finish before the next PC.
            if(["verify","unconfirmed","changed","invalid","rate","interrupted"].includes(row.state))break;
        }
    }
    async update(h,row,valid){
        let op="start",sent=false,errors=0;
        const started=Date.now();
        for(let i=0;i<140&&Date.now()-started<205000;i++){
            if(!valid()||this.workers.voice?.current){row.state="interrupted";return;}
            let result;
            try{
                result=await this.rpc(h,row,op,valid);
                errors=0;
            }catch(e){
                if(e.message==="interrupted"){row.state="interrupted";return;}
                if(op==="start"&&e?.unsupported){row.state="unsupported";return;}
                if(++errors>=14)break;
            }
            // Once sent, only poll. Never repeat a command after a lost reply.
            if(op==="reload")sent=true;
            op="status";
            if(result){
                const state=result.state;
                if(state==="unavailable"||state==="unsupported"){row.state=state;return;}
                if(state==="missing"){row.state="unconfirmed";return;}
                if(version(result.version))row.version=result.version;
                if(finished.has(state)){
                    row.state=state==="updated"&&result.version!==this.run.target?"unconfirmed":state;
                    return;
                }
                if(!waiting.has(state)){row.state="unsupported";return;}
                if(state==="waiting"&&Date.now()-started>19000){row.state="closed";return;}
                if(state==="installed"&&!sent)op="reload";
                row.state=sent&&state==="installed"?"reload":state;
                this.persist();
            }
            await this.service.sleep(1500);
        }
        row.state=sent?"verify":"unconfirmed";
    }
}
module.exports={MobileUpdates,order};
