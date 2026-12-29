"use strict";
const path=require("node:path"),fs=require("node:fs");
const {save}=require("./model");
const {hostKey}=require("./panelRoutes");
const valid=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const methods=new Map([
    ["item/commandExecution/requestApproval","command"],["execCommandApproval","command"],
    ["item/fileChange/requestApproval","files"],["applyPatchApproval","files"],
    ["item/permissions/requestApproval","permissions"],["mcpServer/elicitation/request","tool"],
    ["item/tool/requestUserInput","question"],["item/tool/requestOptionPicker","choice"],
    ["item/tool/requestSetupCodexContextPicker","choice"],["item/plan/requestImplementation","plan"]
]);
const labels=new Map([
    ["command","Подтвердить команду"],["network","Разрешить доступ к сети"],["files","Подтвердить правки"],
    ["permissions","Проверить разрешения"],["tool","Ответить на запрос инструмента"],
    ["question","Ответить на вопрос"],["choice","Выбрать вариант"],["plan","Согласовать план"],
    ["approval","Требуется подтверждение"],["input","Нужен ответ"]
]);
const owner=backend=>backend.peer?hostKey(backend.peer):"local";
const actionDir=dir=>path.join(dir,"desk-actions");
const parentId=id=>/^[1-9]\d{0,9}$/.test(String(id));
const threadOf=p=>p?.threadId??p?.thread?.id??p?.conversationId;

// Only ids, a host fingerprint and a fixed action type leave the router.
// The command, question, user's decision and tool arguments stay in the RPC stream.
function publisher(dir,env=process.env){
    const pid=env.CODEX_ACCOUNT_PROFILES_HOST_PID,started=Number(env.CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT);
    if(!parentId(pid)||!Number.isFinite(started)||started<=0)return ()=>{};
    const file=path.join(actionDir(dir),pid+"-"+process.pid+".json");
    let timer,items=[];
    const write=()=>{try{save(file,{started,at:Date.now(),items});}catch{}};
    return next=>{
        items=next;
        if(items.length){
            write();
            if(!timer){timer=setInterval(write,10000);timer.unref();}
        }else if(timer){
            clearInterval(timer);timer=null;
            try{fs.unlinkSync(file);}catch{}
        }
    };
}

function readActions(dir,now=Date.now(),pid=process.pid,started=now-process.uptime()*1000){
    const data=[],base=actionDir(dir);
    let list;
    try{list=fs.readdirSync(base,{withFileTypes:true});}catch{return data;}
    for(const entry of list){
        const m=/^([1-9]\d{0,9})-([1-9]\d{0,9})\.json$/.exec(entry.name);
        if(!m||Number(m[1])!==pid||!entry.isFile())continue;
        try{
            const file=path.join(base,entry.name);
            if(fs.statSync(file).size>128*1024)continue;
            const state=JSON.parse(fs.readFileSync(file,"utf8"));
            if(!(Math.abs(state.started-started)<10000&&Math.abs(now-state.at)<30000)||!Array.isArray(state.items))continue;
            process.kill(Number(m[2]),0);
            for(const i of state.items){
                if(!valid(i?.thread)||!labels.has(i.kind)||!/^(?:local|[a-f0-9]{20})$/.test(i.host)||
                   !/^(?:handoff-approval:\d+|status:\d+)$/.test(i.id))continue;
                data.push({thread:i.thread,host:i.host,kind:i.kind,id:m[2]+"-"+i.id});
            }
        }catch{}
    }
    return data;
}

class Requests{
    constructor(publish){this.publish=publish;this.pending=new Map();this.recent=new Map();this.flags=new Map();this.seq=0;}
    update(){
        const items=[];
        for(const [id,r] of this.pending){
            if(r.kind&&valid(r.thread))items.push({id,thread:r.thread,host:owner(r.backend),kind:r.kind});
        }
        for(const f of this.flags.values()){
            if(!items.some(i=>i.thread===f.thread&&i.host===f.host))
                items.push({id:f.id,thread:f.thread,host:f.host,kind:f.kind});
        }
        this.publish(items);
    }
    add(backend,id,message){
        const p=message.params,thread=threadOf(p);
        let kind=methods.get(message.method);
        if(kind==="command"&&p?.networkApprovalContext)kind="network";
        this.pending.set(id,{backend,originalId:message.id,thread,turn:p?.turnId,kind});
        if(kind)this.update();
    }
    take(id){
        const r=this.pending.get(id);
        if(!r)return;
        this.pending.delete(id);
        // Codex can send resolved after the client response. Keep only the id
        // mapping so the webview receives the same id it was originally given.
        if(this.recent.size>=256)this.recent.delete(this.recent.keys().next().value);
        this.recent.set(id,r);
        if(r.kind){
            this.flags.delete(owner(r.backend)+":"+r.thread);
            this.update();
        }
        return r;
    }
    resolved(backend,p){
        for(const entries of [this.pending,this.recent])for(const [id,r] of entries){
            if(r.backend!==backend||r.originalId!==p.requestId||(r.thread&&p.threadId&&r.thread!==p.threadId))continue;
            entries.delete(id);
            if(entries===this.pending&&r.kind){
                this.flags.delete(owner(backend)+":"+r.thread);
                this.update();
            }
            return {...p,threadId:p.threadId??r.thread,requestId:id};
        }
    }
    status(backend,thread,status){
        if(!valid(thread)||!status)return;
        const host=owner(backend),key=host+":"+thread,prev=this.flags.get(key);
        const flags=status.type==="active"&&Array.isArray(status.activeFlags)?status.activeFlags:[];
        const kind=flags.includes("waitingOnApproval")?"approval":flags.includes("waitingOnUserInput")?"input":undefined;
        if(kind===prev?.kind)return;
        if(kind)this.flags.set(key,{backend,id:"status:"+(++this.seq),thread,host,kind});
        else this.flags.delete(key);
        this.update();
    }
    clear(backend,thread,turn,manualOnly=false){
        let changed=false;
        for(const entries of [this.pending,this.flags,this.recent])for(const [id,r] of entries){
            if(r.backend!==backend||(thread!=null&&thread!==r.thread)||(turn&&r.turn&&turn!==r.turn)||(manualOnly&&!r.kind))continue;
            entries.delete(id);
            if(r.kind&&entries!==this.recent)changed=true;
        }
        if(changed)this.update();
    }
}
module.exports={Requests,readActions,publisher,threadOf,labels};
