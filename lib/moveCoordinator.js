"use strict";
const {randomUUID}=require("node:crypto");
const {same,valid}=require("./chatProjects");
const {requireOK,validate}=require("./moveFiles");
const matches=(a,b)=>a?.machine===b?.machine&&a?.user===b?.user;
function describe(job){
    const {source,chat,projectHost,destination,mode}=job;
    requireOK(source?.machine&&destination?.machine&&projectHost?.machine&&valid(chat?.id)&&
        matches(chat.project,projectHost)&&["ssh","copy","project"].includes(mode),"route");
    const copy=mode!=="ssh";
    const target=mode==="project"?source:destination;
    const files=copy?destination:projectHost;
    requireOK(mode==="project"?!matches(projectHost,files):!matches(source,target),"route");
    requireOK(!chat.running&&!["moving","route","working","waiting"].includes(chat.state),"busy");
    return {...job,copy,target,files,tx:randomUUID(),peers:new Set()};
}
function report(v){
    return {tx:v.tx,from:v.source.name,source:v.chat.id,to:v.target.name,project:v.files.name,
        fromIdentity:{machine:v.source.machine,user:v.source.user},toIdentity:{machine:v.target.machine,user:v.target.user},
        path:v.project?.cwd,target:v.result?.id,copy:v.copy,published:v.published,attempt:v.attempt,
        archived:v.archived,restored:v.restored,rolledBack:v.rolledBack};
}
// A single connection to each owner lives for the entire transaction. Never
// replay a mutation on timeout. A transport failure can mean a lost reply.
async function transfer(jobs,{ask,progress=()=>{},record,check=()=>{},archive=true}){
    requireOK(jobs.length===1||jobs.length===2,"route");
    const legs=jobs.map(describe),id=randomUUID();
    if(legs.length===2)requireOK(legs[0].chat.id!==legs[1].chat.id&&legs[0].source===legs[1].target&&
        legs[1].source===legs[0].target&&legs.every(v=>v.source!==v.target),"route");
    const write=phase=>record({id,phase,time:Date.now(),legs:legs.map(report)});
    let disconnected=false;
    const call=(v,endpoint,op,p={})=>{
        if(disconnected&&!["release","restore","rollbackTarget"].includes(op))throw Error("offline");
        if(!["release","restore","rollbackTarget"].includes(op))check();
        v.peers.add(endpoint);
        return endpoint.call({tx:v.tx,op,...p});
    };
    let confirmed=false,complete=false;
    // A long copy can leave the other half of an exchange idle for minutes.
    // A heartbeat extends an existing reservation, never creates a new one.
    const heartbeat=setInterval(()=>{
        for(const v of legs)for(const h of v.peers)
            void Promise.resolve().then(()=>h.call({tx:v.tx,op:"keep"})).catch(()=>{disconnected=true;});
    },45000).unref();
    try{
        for(const v of legs){
            const {chat,projectHost,source,copy,root,name,files}=v;
            progress("Проверяю чат и папку на "+source.name);
            const p=await call(v,source,"prepare",{id:chat.id,cwd:chat.cwd});
            // A different message, even a completed one, invalidates the
            // original request. Never migrate a newer conversation silently.
            if(v.head)requireOK(p.head===v.head,"changed");
            requireOK(matches(p.project,projectHost)&&same(p.project.cwd,chat.project.cwd)&&chat.title===p.title,"changed");
            v.turns=p.turns;
            const {plan,skills}=await call(v,projectHost,"project",{copy,cwd:p.project.cwd});
            let cwd=p.project.cwd;
            if(copy){
                validate(plan);
                v.plan=plan;
                cwd=(await call(v,files,"destination",{root,name})).cwd;
                requireOK(cwd&&!legs.some(x=>x!==v&&x.files===files&&same(x.project?.cwd,cwd)),"conflict");
            }
            v.project={machine:files.machine,user:files.user,cwd,name:files.name};
            if(!copy&&Array.isArray(skills))v.project.skills=skills.filter(require("./skillRoutes").nameOk).slice(0,12);
            await call(v,v.target,"route",{project:v.project,copy});
        }
        check();
        if(!await ask(legs,archive))return;
        check();write("approved");confirmed=true;
        for(const v of legs)v.data=(await call(v,v.source,"lock")).data;
        for(const v of legs.filter(v=>v.copy)){
            await call(v,v.files,"receive",{plan:v.plan});
            let bytes=0;
            for(let seq=0;;seq++){
                const chunk=await call(v,v.projectHost,"read",{seq});
                requireOK(chunk.seq===seq,"changed");
                await call(v,v.files,"write",{chunk});
                bytes+=Buffer.byteLength(chunk.data,"base64");
                progress("Копирую на "+v.files.name+" · "+Math.round(bytes*100/Math.max(1,v.plan.bytes))+"%");
                if(chunk.done)break;
            }
            requireOK(bytes===v.plan.bytes,"changed");
            await call(v,v.projectHost,"seal");
        }
        for(const v of legs.filter(v=>v.copy)){
            v.published="pending";write("publishing");
            const r=await call(v,v.files,"publish");
            requireOK(same(r.cwd,v.project.cwd),"changed");
            v.published=true;write("published");
        }
        for(const v of legs){
            progress("Восстанавливаю историю на "+v.target.name);
            const origin={machine:v.source.machine,name:v.source.name,id:v.chat.id};
            v.attempt="import";write("importing");
            const result=await call(v,v.target,"import",{data:v.data,origin});
            requireOK(valid(result.id)&&result.id!==v.chat.id&&result.title===v.chat.title&&result.cwd&&
                (v.target!==v.files||same(result.cwd,v.project.cwd)),"verify");
            v.result=result;write("imported");
        }
        for(const v of legs){
            progress("Сверяю исходник и продолжение на "+v.target.name);
            if(v.copy){
                await call(v,v.projectHost,"seal");
                await call(v,v.files,"verifyFiles");
            }
            await call(v,v.source,"verify",{target:false});
            await call(v,v.target,"verify",{target:true});
        }
        check();write("verified");
        if(archive)for(const v of legs){
            v.attempt="archive";write("archiving");
            const r=await call(v,v.source,"archive");
            requireOK(r.id===v.chat.id,"uncertain");
            v.archived=true;
        }
        complete=true;
        write("done");
        return legs.map(v=>({...report(v),chat:{...v.result,host:v.target.id}}));
    }catch(error){
        if(!confirmed)throw error;
        // Don't hide a verified continuation if we cannot establish whether
        // its original is still available. Keep published directories intact.
        let uncertain=complete;
        if(!complete)for(const v of legs.filter(v=>v.attempt==="archive").reverse()){
            try{
                requireOK((await call(v,v.source,"restore")).id===v.chat.id);
                v.restored=true;
            }catch{uncertain=true;}
        }
        if(!uncertain)for(const v of legs.filter(v=>v.result)){
            try{
                requireOK((await call(v,v.target,"rollbackTarget")).id===v.result.id);
                v.rolledBack=true;
            }catch{uncertain=true;}
        }
        uncertain||=legs.some(v=>v.attempt==="import"&&!v.result||v.published==="pending");
        try{write(uncertain?"review":"stopped");}catch{uncertain=true;}
        if(uncertain)throw Error("uncertain");
        throw error;
    }finally{
        clearInterval(heartbeat);
        await Promise.allSettled(legs.flatMap(v=>[...v.peers].map(async h=>call(v,h,"release"))));
    }
}
module.exports={transfer,matches,describe};
