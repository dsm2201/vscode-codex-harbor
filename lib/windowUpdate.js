"use strict";
// A mailbox next to the owner's session/profile registration. Only fixed
// operations are accepted. Paths, packages and VS Code commands stay local.
const fs=require("node:fs"),path=require("node:path"),{randomUUID,createHash}=require("node:crypto");
const {load,save}=require("./model");
const version=x=>typeof x==="string"&&/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(x);
const uuid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const terminal=new Set(["current","updated","dirty","busy","failed","changed","expired","invalid","rate","network"]);
const age=(r,ms)=>Number.isSafeInteger(r.at)&&r.at<=Date.now()&&Date.now()-r.at<ms;
function file(owner){return owner+".window-update";}
function mutate(f,fn){
    const lock=f+".lock";
    let handle;
    try{handle=fs.openSync(lock,"wx",0o600);}catch{return;}
    try{
        const r=fn(load(f,null));
        if(r)save(f,r);
        return r;
    }finally{fs.closeSync(handle);fs.unlinkSync(lock);}
}
function request(owner,p,busy){
    if(!owner||!uuid(p?.id)||!version(p.target)||!["start","status","reload"].includes(p.op))throw Error("scope");
    const f=file(owner);
    const match=r=>r?.id===p.id&&r.target===p.target;
    const project=r=>({state:r.state,version:version(r.version)?r.version:undefined});
    if(p.op==="status"){
        const row=load(f,null);
        return match(row)?project(row):{state:"missing"};
    }
    const result=mutate(f,r=>{
        if(match(r)){
            if(p.op==="reload"&&r.state==="installed"&&age(r,210000))
                return {...r,state:busy?"busy":"reload",reloadAt:Date.now()};
            return;
        }
        if(p.op!=="start"||r&&!terminal.has(r.state)&&age(r,240000))return;
        return {id:p.id,target:p.target,at:Date.now(),state:busy?"busy":"waiting"};
    })||load(f,null);
    return match(result)?project(result):{state:"busy"};
}
function unsafe(vscode,context){
    const {workspace:w,window}=vscode;
    if(!w.isTrusted)return "changed";
    if(w.textDocuments.some(x=>x.isDirty)||w.notebookDocuments?.some(x=>x.isDirty)||
        window.tabGroups.all.some(g=>g.tabs.some(t=>t.isDirty)))return "dirty";
    const rollback=load(path.join(context.globalStorageUri.fsPath,"rollback.json"),null);
    if(rollback?.file){
        const activity=require("./deskActivity").readActivity(path.dirname(rollback.file));
        if([...activity.values()].some(t=>["working","tools","provider","compacting"].includes(t.state)))return "busy";
    }
}
function listener({version:local,workspace,unsafe,install,reload}){
    const instance=randomUUID();
    let running=false;
    return async(owner,valid)=>{
        if(!owner||running)return;
        const f=file(owner),r=load(f,null);
        if(!r||!uuid(r.id)||!version(r.target)||terminal.has(r.state))return;
        const same=x=>x?.id===r.id&&x.target===r.target&&x.state===r.state;
        const step=(state,extra={})=>mutate(f,x=>valid()&&same(x)?{...x,state,...extra}:null);
        if(!age(r,240000)){step("expired");return;}
        if(r.state==="reloading"){
            if(instance!==r.instance&&workspace===r.workspace&&local===r.target)
                step("updated",{version:local});
            return;
        }
        if(r.state==="reload"&&r.instance===instance){
            const issue=unsafe();
            if(issue||!age({at:r.reloadAt},10000)){step(issue||"expired");return;}
            if(!step("reloading"))return;
            try{await reload();}catch{
                mutate(f,x=>x?.id===r.id&&x.state==="reloading"?{...x,state:"failed"}:null);
            }
            return;
        }
        if(r.state!=="waiting")return;
        if(!age(r,16000)){step("expired");return;}
        const issue=unsafe();
        if(issue){step(issue);return;}
        if(!require("./releases").newer(r.target,local)){step("current",{version:local});return;}
        if(!step("installing",{instance,workspace,version:local}))return;
        running=true;
        try{
            let state="failed";
            try{state=await install(r.target);}catch{}
            if(!["installed","busy","network","invalid","rate","changed"].includes(state))state="failed";
            mutate(f,x=>x?.id===r.id&&x.state==="installing"&&x.instance===instance?
                {...x,state:valid()?(unsafe()||state):"changed"}:null);
        }finally{running=false;}
    };
}
function watch(vscode,context,updates,profileFile){
    const w=vscode.workspace;
    const workspace=createHash("sha256").update(JSON.stringify([context.globalStorageUri.fsPath,
        w.workspaceFile?.toString(),w.workspaceFolders?.map(x=>x.uri.toString())])).digest("hex");
    const tick=listener({version:updates.model().version,workspace,unsafe:()=>unsafe(vscode,context),
        install:target=>updates.installTarget(target),reload:()=>vscode.commands.executeCommand("workbench.action.reloadWindow")});
    let disposed=false;
    const timer=setInterval(async()=>{
        try{
            const owner=profileFile();
            await tick(owner,()=>!disposed&&w.isTrusted&&owner===profileFile());
        }catch{/* An unavailable profile is never eligible for reload. */}
    },1500);
    timer.unref();
    return {dispose(){disposed=true;clearInterval(timer);}};
}
module.exports={request,listener,watch,unsafe};
