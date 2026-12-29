"use strict";
// A mirror receives only a reviewed Git bundle. No GitHub credentials travel over SSH.
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {spawn}=require("node:child_process");
const {createHash,randomUUID}=require("node:crypto");
const {save,load}=require("./model");
const {base,check,run}=require("./snapshots");
function receive(meta,body){
    const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto"),cp=require("node:child_process");
    if(!/^[a-z0-9][a-z0-9_-]{0,50}$/.test(meta.id)||!/^checkpoints\/[a-z0-9_-]{1,60}$/.test(meta.branch)||
        !/^[0-9a-f]{40}$/.test(meta.commit)||!Number.isSafeInteger(meta.saved)||!Number.isSafeInteger(meta.files)||
        !/^[\w-]+\/[\w.-]+$/.test(meta.repo))throw Error("bad bundle");
    const dir=path.join(process.env.LOCALAPPDATA,"CodexHandoff","Recovery",meta.id);
    fs.mkdirSync(dir,{recursive:true});
    const dest=path.join(dir,meta.commit+".bundle"),tmp=dest+"."+crypto.randomUUID()+".tmp";
    const pointer=path.join(dir,"copy.json");
    const data=Buffer.from(body,"base64");
    if(data.length>48*1024*1024||crypto.createHash("sha256").update(data).digest("hex")!==meta.hash)throw Error("data");
    if(fs.existsSync(pointer)){
        const old=JSON.parse(fs.readFileSync(pointer,"utf8"));
        if(old.saved>meta.saved&&old.commit!==meta.commit)throw Error("outdated");
    }
    try{
        fs.writeFileSync(tmp,data,{flag:"wx"});
        const git=path.join(process.env.ProgramFiles,"Git","cmd","git.exe");
        const heads=cp.execFileSync(git,["bundle","list-heads",tmp],{cwd:dir,encoding:"utf8",timeout:10000,windowsHide:true});
        if(heads.trim()!==meta.commit+" refs/heads/"+meta.branch)throw Error("heads");
        fs.renameSync(tmp,dest);
        fs.writeFileSync(tmp,JSON.stringify(meta),{flag:"wx"});fs.renameSync(tmp,pointer);
        // Keep two complete copies so a failed update cannot spoil the previous one.
        const stale=fs.readdirSync(dir).filter(n=>/^[0-9a-f]{40}\.bundle$/.test(n)&&path.join(dir,n)!==dest)
            .map(n=>path.join(dir,n)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
        for(const file of stale.slice(1))try{fs.unlinkSync(file);}catch{}
        console.log(meta.commit);
    }finally{fs.rmSync(tmp,{force:true});}
}
function deliver(alias,meta,data){
    if(!/^[A-Za-z0-9][A-Za-z0-9.-]{0,80}$/.test(alias))throw Error("alias");
    return new Promise((ok,fail)=>{
        const child=spawn(path.join(process.env.SystemRoot,"System32","OpenSSH","ssh.exe"),[
            "-T","-o","StrictHostKeyChecking=yes","-o","BatchMode=yes","-o","ConnectTimeout=6","-o","ConnectionAttempts=1",
            "-o","ForwardAgent=no","-o","ClearAllForwardings=yes","-o","PermitLocalCommand=no",alias,"node -"
        ],{windowsHide:true,stdio:["pipe","pipe","ignore"]});
        let answer="";
        const timer=setTimeout(()=>{child.kill();fail(Error("timeout"));},30000);
        child.once("error",fail);child.stdin.on("error",()=>{});
        child.stdout.on("data",b=>{if(answer.length<200)answer+=b.toString();});
        child.once("close",code=>{
            clearTimeout(timer);
            if(code||answer.trim()!==meta.commit)return fail(Error("no receipt"));
            ok();
        });
        child.stdin.end("("+receive.toString()+")("+JSON.stringify(meta)+",'"+data.toString("base64")+"');");
    });
}
async function replicate(root,p,send=deliver){
    check(p);
    const dir=path.join(root,p.id),source=path.join(dir,"objects.git"),file=path.join(dir,"replicas.json");
    const s=load(path.join(dir,"state.json"),{}),peers=load(file,{});
    if(!s.commit||s.commit!==s.confirmed||s.issue)return;
    const pending=(p.mirrors||[]).filter(a=>peers[a]?.commit!==s.commit&&!(peers[a]?.retryAt>Date.now()));
    if(!pending.length)return;
    const tmp=path.join(dir,randomUUID()+".bundle");
    try{
        run(source,["bundle","create",tmp,"refs/heads/"+p.branch]);
        const data=fs.readFileSync(tmp);
        if(data.length>48*1024*1024)throw Error("size");
        const meta={id:p.id,repo:p.repo,branch:p.branch,commit:s.commit,saved:s.saved,files:s.files,hash:createHash("sha256").update(data).digest("hex")};
        await Promise.all(pending.map(async alias=>{
            try{
                await send(alias,meta,data);
                peers[alias]={commit:s.commit,at:Date.now()};
            }catch{
                const failures=(peers[alias]?.failures||0)+1;
                peers[alias]={...peers[alias],failures,retryAt:Date.now()+Math.min(900000,15000*2**Math.min(6,failures))};
            }
        }));
        save(file,peers);
    }finally{fs.rmSync(tmp,{force:true});}
}
function restore(id,root=base()){
    if(!/^[a-z0-9][a-z0-9_-]{0,50}$/.test(id))throw Error("id");
    const dir=path.join(root,id);
    const copy=load(path.join(dir,"copy.json"),null);
    const state=copy||load(path.join(dir,"state.json"),{});
    if(!/^[a-f0-9]{40}$/.test(state.commit))throw Error("snapshot");
    let source=path.join(dir,"objects.git");
    if(copy){
        source=path.join(dir,state.commit+".bundle");
        if(createHash("sha256").update(fs.readFileSync(source)).digest("hex")!==copy.hash)throw Error("integrity");
    }
    const work=path.join(root,"Restored");
    fs.mkdirSync(work,{recursive:true});
    const dest=fs.mkdtempSync(path.join(work,id+"-"+state.commit.slice(0,8)+"-"));
    run(work,["-c","protocol.file.allow=always","clone","--no-checkout","--no-local",source,dest]);
    run(dest,["fsck","--strict","--no-progress"]);
    run(dest,["checkout","--quiet","-b","work/"+id+"-"+randomUUID().slice(0,8),state.commit]);
    run(dest,["remote","remove","origin"]);
    if(run(dest,["rev-parse","HEAD"])!==state.commit)throw Error("verify");
    return dest;
}
if(require.main===module&&process.argv[2]==="restore"){
    try{console.log(restore(process.argv[3]));}catch{process.exitCode=2;}
}
module.exports={receive,replicate,restore};
