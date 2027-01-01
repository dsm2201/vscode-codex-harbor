"use strict";
const path=require("node:path");
const {load,save}=require("./model");

// Keep the trusted HTTPS endpoint available. Only the durable, scoped Desk
// bridges can be started here. No host names, paths or PIDs come from the PWA.
class MobileWorkers{
    constructor(m,dir,desk,voice){
        this.m=m;this.desk=desk;this.voice=voice;
        this.hosts=[...desk.hosts.values()];
        this.active=0;this.changing=false;
        if(/^[a-f0-9]{64}$/.test(m.bound)){
            this.file=path.join(dir,"workers-"+m.bound+".json");
            try{this.pause(load(this.file,null)?.paused===true);}catch{this.pause(true);}
        }
    }
    pause(value){
        this.paused=value;
        for(const h of this.hosts)h.bridge.suspended=value;
    }
    busy(){
        return !!(this.active||this.m.view||this.voice?.current||this.m.guestTimer||this.m.attempt||
            this.hosts.some(h=>[...h.chats.values()].some(t=>t.turnId||t.sending||t.queued||t.pending.size||t.voice)));
    }
    async change(op,valid){
        if(!this.file||!["start","stop"].includes(op)||!valid()||this.m.mode!=="trusted"||
            this.hosts.some(h=>!h.spec.durable))throw Error("Проверьте доступ к компьютерам.");
        if(this.changing||this.updating)throw Error("Harbor уже меняет подключения. Подождите.");
        const stop=op==="stop";
        if(stop&&this.busy())throw Error("Сейчас идёт работа. Завершите задачу, звонок, передачу экрана или гостевой доступ и повторите.");
        this.changing=true;
        try{
            save(this.file,{paused:stop});
            this.pause(stop);
            this.m.watchStorage?.();
            const results=await Promise.all(this.hosts.map(async h=>{
                const {id}=h.spec,b=h.bridge;
                if(stop){
                    if(!b.child&&!b.connected)return {id,state:"off"};
                    let state="detached";
                    if(b.connected)try{
                        const reply=await b.call("handoff/release",{},6500);
                        if(["idle","shared","busy"].includes(reply?.state))state=reply.state;
                    }catch{} // Older owners retire on their regular idle timeout.
                    b.disconnect();b.retryAt=0;
                    return {id,state};
                }
                try{
                    h.touched=Date.now();
                    await b.open(true);
                    if(!valid())throw Error();
                    const r=await b.call("handoff/runtime",{},5000);
                    return {id,state:r?.state==="ready"?"ready":"checking",
                        version:/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(r?.harbor)?r.harbor:undefined};
                }catch{return {id,state:b.connected?"checking":"unavailable"};}
            }));
            return {paused:stop,results};
        }finally{this.changing=false;}
    }
}
module.exports={MobileWorkers};
