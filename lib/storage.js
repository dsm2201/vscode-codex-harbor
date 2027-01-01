"use strict";
const path=require("node:path"),{spawn}=require("node:child_process");
const {storageAgent}=require("./storageAgent");
const {storageInsights}=require("./storageInsights");
const {storageFiles}=require("./storageFiles");
const {windowsStorage}=require("./storageWindows");
const {options,pipeSSH}=require("./transport");

// A fixed worker with a closed request schema. No remote code, files, raw
// stderr, titles or shell text are loaded from a peer into this process.
function program(q,p){
    const machine=p?.machine||"",user=p?.user?.includes("@")?"":p?.user||"";
    return [
        '"use strict";',
        "const check=(wanted,actual)=>!wanted||wanted.toLowerCase()===actual?.toLowerCase();",
        "if(!check("+JSON.stringify(machine)+",process.env.COMPUTERNAME)||!check("+JSON.stringify(user)+",process.env.USERNAME))process.exit(41);",
        storageFiles.toString(),windowsStorage.toString(),storageInsights.toString(),storageAgent.toString(),
        "console.log(JSON.stringify(storageAgent("+JSON.stringify(q)+",windowsStorage,storageFiles)));"
    ].join("\n");
}
function execute(q,p,dir){
    return new Promise(resolve=>{
        const error={error:"offline"};
        try{
            const env={...process.env};
            for(const k of Object.keys(env))if(/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|CODEX_.*)$/i.test(k))delete env[k];
            const node=path.join(process.env.ProgramW6432||process.env.ProgramFiles,"nodejs","node.exe");
            const worker=spawn(p?pipeSSH(p):node,p?[...options(p,dir),"node -"]:["-"],{
                cwd:require("node:os").homedir(),env,windowsHide:true,stdio:["pipe","pipe","ignore"]
            });
            const readOnly=["scan","monitor","survey"].includes(q.op);
            let out="",done=false;
            const finish=value=>{if(!done){done=true;clearTimeout(timer);resolve(value);}};
            // Never abort a writer or replay an operation if the SSH reply is lost.
            const timer=setTimeout(()=>finish(readOnly?error:{error:"unknown"}),readOnly?150000:3600000);
            worker.stdout.setEncoding("utf8");
            worker.stdout.on("data",s=>{if(out.length<65536)out+=s;});
            worker.on("error",()=>finish(error));
            worker.stdin.on("error",()=>{});
            worker.on("close",status=>{
                if(status===41)return finish({error:"identity"});
                if(status===0&&out.length<65536){
                    try{
                        const r=JSON.parse(out);
                        if(r?.error||Array.isArray(q.op==="monitor"?r?.disks:r?.drives))return finish(r);
                    }catch{}
                }
                finish(readOnly?error:{error:"unknown"});
            });
            worker.stdin.end(program(q,p)+"\n");
        }catch{resolve(error);}
    });
}
function level(free,total,goal=0){
    if(!(Number.isFinite(free)&&Number.isFinite(total)&&total>0&&free>=0))return 0;
    return free/total<0.10?2:free/total<0.15?1:Number.isFinite(goal)&&goal<=total&&free<goal?0.5:0;
}
const groups=new Map();
function watch(root,listener){
    let group=groups.get(root);
    if(!group){
        const listeners=new Set();
        const tick=async()=>{
            try{
                const specs=require("../desk/connections").devices(root);
                const rows=await Promise.all(specs.map(async s=>({name:s.name,id:s.id,...await s.storage({op:"monitor"})})));
                for(const fn of listeners)Promise.resolve().then(()=>fn(rows)).catch(()=>{});
            }catch{}finally{
                if(listeners.size)group.timer=setTimeout(tick,10*60000).unref();
            }
        };
        group={listeners,timer:setTimeout(tick,25000+Math.random()*20000).unref()};
        groups.set(root,group);
    }
    group.listeners.add(listener);
    return {dispose(){
        if(group.listeners.delete(listener)&&!group.listeners.size){
            clearTimeout(group.timer);groups.delete(root);
        }
    }};
}
function alerts(rows){
    return rows.flatMap(r=>(Array.isArray(r.disks)?r.disks:[]).filter(d=>/^[A-Z]:$/.test(d?.drive)&&level(d.free,d.total,d.goal))
        .map(d=>({...d,name:r.name,key:r.id+"-"+d.drive,level:level(d.free,d.total,d.goal)})));
}
module.exports={execute,program,level,watch,alerts};
