"use strict";
// A window may reload while the mobile client keeps the shared owner alive.
// Use only the selected profile in this Windows session. Never start a chat
// or a second owner just to refresh the Updates panel.
const net=require("node:net");
const {existing,location,pipeName}=require("./deskHost");
const {load}=require("./model");
const {newer}=require("./ownerUpgrade");
const {readWindowProfile,windowIdentity}=require("./deskProfile");

function registration(env){
    const file=location(env),record=existing(file);
    if(!(record?.runtime>=2)||!newer(record.harbor,"0.0.0"))return;
    const r=load(file+".runtime",null);
    if(r?.owner!==record.pid||r.harbor!==record.harbor)return;
    const u=r.upgrade;
    const status={version:r.harbor};
    if(["waiting","failed"].includes(u?.state)&&newer(u.target,r.harbor)){
        status.state=u.state;
        status.target=u.target;
    }
    return {record,status};
}

// Same authenticated version hint as a connecting proxy. No executable
// path, initialization, subscriptions, user input or commands on this socket.
function announce(record,version){
    return new Promise(resolve=>{
        const socket=net.connect(pipeName(record.pipe));
        const finish=ok=>{socket.destroy();resolve(ok);};
        socket.setTimeout(2000,()=>finish(false));
        socket.once("error",()=>finish(false));
        socket.once("close",()=>resolve(false));
        socket.once("connect",()=>socket.write(record.auth+" "+version+"\n"));
        socket.once("data",b=>finish(b.toString()==="READY\n"));
    });
}
function monitor(read,notify=announce){
    let last,inFlight=false;
    return async version=>{
        const entry=read();
        if(!entry)return;
        const {record,status}=entry;
        if(!inFlight&&newer(version,status.version)&&(last?.pipe!==record.pipe||newer(version,last.version))){
            inFlight=true;
            try{
                if(await notify(record,version))last={pipe:record.pipe,version};
            }finally{inFlight=false;}
        }
        return status;
    };
}

function watch(workspace,switchRoot,version,change){
    const {exec,ps}=require("./transport");
    const identity=windowIdentity();
    let session,disposed=false,checking=false,last,target=version;
    const check=monitor(()=>{
        const profile=readWindowProfile(switchRoot,identity);
        if(profile)return registration({LOCALAPPDATA:process.env.LOCALAPPDATA,HANDOFF_SESSION:session,HANDOFF_PROFILE_HOME:profile.home});
    });
    async function tick(){
        if(checking||disposed||!workspace.isTrusted)return;
        checking=true;
        let status;
        try{
            if(!session){
                if(!readWindowProfile(switchRoot,identity))return;
                const id=await exec(ps,["-NoProfile","-NonInteractive","-Command","[Diagnostics.Process]::GetCurrentProcess().SessionId"],4000);
                if(!/^[1-9]\d{0,8}$/.test(id))return;
                session=id;
            }
            if(disposed||!workspace.isTrusted)return;
            status=await check(target);
        }catch{}finally{checking=false;}
        if(disposed||!workspace.isTrusted||JSON.stringify(status)===JSON.stringify(last))return;
        last=status;
        change(status);
    }
    const timer=setInterval(tick,10000);
    timer.unref();
    void tick();
    return {
        profileFile(){
            if(disposed||!session||!workspace.isTrusted)return;
            const profile=readWindowProfile(switchRoot,identity);
            if(profile)return location({LOCALAPPDATA:process.env.LOCALAPPDATA,HANDOFF_SESSION:session,HANDOFF_PROFILE_HOME:profile.home});
        },
        installed(v){if(newer(v,target)){target=v;void tick();}},
        dispose(){disposed=true;clearInterval(timer);}
    };
}
module.exports={registration,announce,monitor,watch};
