"use strict";
const path=require("node:path"),fs=require("node:fs");
const {same,valid}=require("./chatProjects");
const {save,load}=require("./model");
const {Stream,Receiver,snapshot,destination,requireOK}=require("./moveFiles");
const {messages,importThread,cleanTitle}=require("./moveHistory");
const {machine,user,isAnchor,readLink,makeLink,configured,Environments}=require("./remoteWorkspace");
const {families,organize}=require("./threadHistory");
const isArchived=t=>t.archived===true||t.path&&path.basename(path.dirname(t.path))==="archived_sessions";
const local=(cwd)=>({machine:machine(),user:user(),cwd});
function failure(e){
    return ["busy","changed","history","files","project","destination","exists","size","link","sensitive","verify","reverse","tunnel",
        "route","conflict","stale","offline","incomplete","import","locked","uncertain"].includes(e?.message)?e.message:"operation";
}
class MoveHost{
    constructor(owner){
        this.owner=owner;this.projects=owner.projects;
        this.dir=path.join(this.projects.dir,"moves");
        this.call=(m,p)=>owner.call(m,p);
        this.env=new Environments(owner);
        this.operations=new Map();this.locks=new Map();
    }
    // Voice delegation happens inside Codex and cannot use dispatch() to select
    // the remote executor for each turn. The owner of the actual files is safe.
    voiceLocal(key,cwd){
        if(isAnchor(cwd))return false;
        try{return valid(key)&&!isAnchor(load(this.path(key),null)?.cwd);}
        catch{return false;}
    }
    // A configured executor must not become the implicit default of a local chat.
    dispatch(message,send){
        const {id,method,params:p}=message;
        const key=p?.threadId;
        if(!p||!["turn/start","thread/start","thread/settings/update","thread/queue/add","thread/queue/start"].includes(method))return send(message);
        const reject=()=>this.owner.fromCodex({id,error:{code:-32000,message:"Harbor · Проверьте подключение SSH к проекту. Запрос не отправлен."}});
        const known=this.owner.metadata.get(key)?.cwd;
        let remembered;
        if(valid(key)){
            try{remembered=load(this.path(key),null)?.cwd;}catch{return reject();}
        }
        const cwd=isAnchor(remembered)?remembered:known||p.cwd;
        const pin=async()=>{
            const root=cwd||valid(key)&&(await this.call("thread/read",{threadId:key,includeTurns:false})).thread?.cwd;
            if(valid(key))requireOK(root,"route");
            const link=readLink(this.projects,root);
            if(link){
                requireOK(!method.startsWith("thread/queue/"),"route");
                const environments=await this.env.connect(link);
                requireOK(!this.owner.runtime?.switching&&!this.owner.runtime?.broken,"offline");
                if(id!==undefined&&!this.owner.jobs.has(id)&&!this.owner.external.has(id))throw Error("expired");
                const enriched=method==="turn/start"&&this.projects.enrich?
                    this.projects.enrich(p,root,link.skills||[]):p;
                return send({...message,params:{...enriched,cwd:root,runtimeWorkspaceRoots:[root],environments}});
            }
            if(this.env.enabled&&method.startsWith("thread/queue/")){
                // Queue calls have no environment selector. Set a local one
                // on the thread before allowing automatic queue execution.
                await this.call("thread/settings/update",{threadId:key,cwd:root});
                requireOK(!this.reserved(key),"busy");
                return send(message);
            }
            if(this.env.enabled&&root){
                const roots=p.runtimeWorkspaceRoots||[root];
                return send({...message,params:{...p,environments:[{environmentId:"local",cwd:root,runtimeWorkspaceRoots:roots}]}});
            }
            send(message);
        };
        if(isAnchor(cwd)||this.env.enabled||!cwd&&valid(key))void pin().catch(reject);
        else send(message);
    }
    path(id){requireOK(valid(id),"stale");return path.join(this.dir,id+".json");}
    busy(id){
        const o=this.owner;
        return o.running(id)||o.restoring.has(id)||o.archiving.has(id)||o.memory.moves.has(id)||o.memory.summaries.has(id)||
            [...o.requests.values()].some(r=>r.key===id)||[...o.jobs.values()].some(j=>j.key===id&&j.method!=="thread/read");
    }
    async idle(id,cwd,head){
        requireOK(valid(id)&&!this.busy(id),"busy");
        const {thread:t}=await this.call("thread/read",{threadId:id,includeTurns:false});
        requireOK(t?.id===id&&!t.ephemeral&&!isArchived(t)&&same(t.cwd,cwd),"changed");
        requireOK(["idle","notLoaded"].includes(t.status?.type),"busy");
        const q=await this.call("thread/queue/list",{threadId:id});
        requireOK(q.data?.length===0&&!q.nextCursor,"busy");
        const {data}=await this.call("thread/turns/list",{threadId:id,sortDirection:"desc",limit:1,itemsView:"full"});
        requireOK(data?.[0]?.status==="completed"&&data[0].id&&!this.busy(id),"busy");
        requireOK(!head||head===data[0].id,"changed");
        return {t,head:data[0].id};
    }
    async board(){
        const o=this.owner,found=new Map(),seen=new Set();
        let cursor=null;
        do{
            const r=await this.call("thread/list",{limit:100,archived:false,cursor,sourceKinds:["vscode","cli","appServer"],modelProviders:[],useStateDbOnly:true});
            for(const t of r.data)if(valid(t.id)&&!t.ephemeral&&!isArchived(t)&&t.cwd)found.set(t.id,t);
            cursor=r.nextCursor;
            if(cursor&&seen.has(cursor))throw Error("changed");
            seen.add(cursor);
        }while(cursor&&found.size<500);
        for(const id of o.active.keys())if(!found.has(id)){
            const t=(await this.call("thread/read",{threadId:id,includeTurns:false})).thread;
            if(t?.id===id&&t.cwd&&!t.ephemeral)found.set(id,t);
        }
        const threads=[...found.values()],links=families(o.memory.dir,threads);
        const rows=threads.map(t=>{
            let cwd=t.cwd,project,issue=false;
            try{cwd=this.projects.cwd(t.id,cwd,true);project=readLink(this.projects,cwd)||local(cwd);}catch{issue=true;}
            let entry=o.memory.rows.get(t.id);
            if(!entry)try{
                const file=o.memory.file(t.id);
                if(fs.existsSync(file)&&fs.statSync(file).size<=512*1024)entry=load(file,null);
            }catch{}
            const waiting=[...o.requests.values()].some(r=>r.key===t.id);
            const running=waiting||o.running(t.id)||t.status?.type==="active";
            const state=issue?"route":waiting?"waiting":running?"working":o.binding.has(t.id)||o.memory.moves.has(t.id)?"moving":
                entry?.status==="остановлено"?"stopped":entry?.status==="готово"?"done":"idle";
            let origin;
            try{origin=load(this.path(t.id),null)?.origin;}catch{}
            return {id:t.id,title:cleanTitle(t),cwd,project,origin,updatedAt:t.updatedAt,recencyAt:t.recencyAt,
                family:links[t.id],state,running,percent:entry?.contextPercent??o.meterReadings.get(o.metadata.get(t.id))?.contextPercent,
                task:running&&Array.isArray(entry?.tasks)?String(entry.tasks.at(-1)||"").slice(0,125):undefined};
        });
        return {protocol:1,machine:machine(),user:user(),roots:this.projects.roots,more:!!cursor,
            rows:organize(rows).filter(t=>!t.prior).map(({family,...r})=>r)};
    }
    lock(s,step,id){
        requireOK(valid(id)&&!this.busy(id)&&!this.owner.binding.has(id),"locked");
        // Share the reservation across profile owners of this Windows user.
        const file=this.path(id)+".lock";
        fs.mkdirSync(this.dir,{recursive:true});
        try{fs.writeFileSync(file,JSON.stringify({pid:process.pid,tx:step.tx}),{flag:"wx",mode:0o600});}
        catch{throw Error("locked");}
        this.owner.binding.add(id);this.locks.set(id,s);step.ids.push(id);
    }
    reserved(id){
        if(!valid(id))return false;
        if(this.locks.has(id))return true;
        const file=this.path(id)+".lock";
        if(!fs.existsSync(file))return false;
        try{
            const r=load(file,null);
            if(!Number.isSafeInteger(r?.pid)||r.pid<1||!valid(r.tx))return true;
            try{process.kill(r.pid,0);return true;}catch(e){if(e.code!=="ESRCH")return true;}
            // Never replay an interrupted move. Only remove an abandoned lock.
            if(load(file,null)?.tx===r.tx)fs.unlinkSync(file);
            return fs.existsSync(file);
        }catch{return true;}
    }
    async release(s,step){
        if(step.pending){step.abandoned=true;return;}
        clearTimeout(step.timer);
        this.operations.delete(step.tx);
        for(const id of step.ids)if(this.locks.get(id)===s){
            this.owner.binding.delete(id);this.locks.delete(id);
            const file=this.path(id)+".lock";
            try{if(load(file,null)?.tx===step.tx)fs.unlinkSync(file);}catch{}
        }
        await step.incoming?.discard().catch(()=>{});
    }
    leave(s){for(const step of this.operations.values())if(step.s===s)void this.release(s,step);}
    async request(s,p){
        requireOK(this.owner.clients.has(s)&&s.mobile&&s.ready&&!this.owner.runtime?.switching&&!this.owner.runtime?.broken,"offline");
        if(p.op==="board")return this.board();
        requireOK(valid(p.tx),"stale");
        if(p.op==="inspect"){
            let id=p.id;
            if(!id&&p.target){
                const found=fs.readdirSync(this.dir).filter(name=>name.endsWith(".json")&&valid(name.slice(0,-5))&&
                    load(path.join(this.dir,name),null)?.tx===p.tx);
                requireOK(found.length===1,"uncertain");
                id=found[0].slice(0,-5);
            }
            requireOK(valid(id)&&(!p.target||load(this.path(id),null)?.tx===p.tx),"uncertain");
            const {thread}=await this.call("thread/read",{threadId:id,includeTurns:false});
            requireOK(thread?.id===id&&!thread.ephemeral&&(thread.path||typeof thread.archived==="boolean"),"uncertain");
            return {id,archived:!!isArchived(thread)};
        }
        let v=this.operations.get(p.tx);
        if(p.op==="keep"){
            requireOK(v?.s===s&&!v.abandoned,"stale");
            if(!v.pending)v.timer?.refresh();
            return {};
        }
        if(!v){
            requireOK(this.operations.size<12,"busy");
            v={s,tx:p.tx,ids:[]};this.operations.set(p.tx,v);
        }
        requireOK(v.s===s&&!v.pending&&!v.abandoned,"busy");
        if(p.op==="release"){await this.release(s,v);return {};}
        clearTimeout(v.timer);v.pending=true;
        try{return await this.step(v,p);}
        finally{
            v.pending=false;
            if(v.abandoned||!this.owner.clients.has(s))await this.release(s,v);
            else v.timer=setTimeout(()=>void this.release(s,v),180000).unref();
        }
    }
    async verify(v,which){
        const chat=v[which];requireOK(chat&&this.locks.get(chat.id)===v.s,"stale");
        const {t}=await this.idle(chat.id,chat.cwd,chat.head);
        requireOK(this.owner.clients.has(v.s)&&!v.abandoned&&cleanTitle(t)===chat.title,"changed");
        return t;
    }
    async step(v,p){
        const {op}=p,map=this.projects;
        if(op==="prepare"){
            requireOK(!v.source&&valid(p.id)&&!this.reserved(p.id)&&this.owner.memory.canBind(p.id),"busy");
            const {t,head}=await this.idle(p.id,p.cwd);
            const project=readLink(map,t.cwd)||local(t.cwd);
            const {data,head:exported}=await messages(this.call,t);
            requireOK(head===exported,"changed");
            v.source={id:t.id,cwd:t.cwd,title:data.title,head};
            v.data=data;
            return {project,head,title:data.title,turns:data.turns.length};
        }
        if(op==="lock"){
            requireOK(v.source&&!this.reserved(v.source.id)&&this.owner.memory.canBind(v.source.id),"locked");
            this.lock(v.s,v,v.source.id);
            await this.verify(v,"source");return {data:v.data};
        }
        if(op==="project"){
            requireOK(map.allowed(p.cwd)&&!map.isNeutral(p.cwd),"project");
            if(!p.copy){
                const skills=(map.selected?.(p.cwd)||[]).map(s=>s.name).filter(s=>s!=="project-continuity");
                return skills.length?{skills}:{};
            }
            requireOK(!v.outgoing,"stale");
            const plan=await snapshot(p.cwd);
            v.outgoing=new Stream(p.cwd,plan);
            return {plan};
        }
        if(op==="destination"){
            requireOK(!v.dest,"stale");
            v.dest=await destination(map,p.root,p.name);v.root=p.root;v.name=p.name;
            return {cwd:v.dest};
        }
        if(op==="receive"){
            requireOK(v.dest&&!v.incoming,"stale");
            v.incoming=await Receiver.start(map,v.root,v.name,p.plan);return {};
        }
        if(op==="read")return v.outgoing.read(p.seq);
        if(op==="write"){await v.incoming.write(p.chunk);return {};}
        if(op==="seal"){
            requireOK(v.outgoing&&(await snapshot(v.outgoing.cwd)).hash===v.outgoing.plan.hash,"changed");return {};
        }
        if(op==="publish")return {cwd:await v.incoming.finish()};
        if(op==="verifyFiles"){
            const receiver=v.incoming;
            requireOK(receiver?.committed&&map.allowed(receiver.dest)&&
                (await snapshot(receiver.dest,true)).hash===receiver.plan.hash,"changed");
            return {};
        }
        if(op==="route"){
            requireOK(!v.route&&p.project?.machine&&p.project?.user&&path.isAbsolute(p.project.cwd),"route");
            v.route=p.project;
            if(p.project.machine!==machine()){
                configured(p.project);
                // The tunnel is opened only after the user confirms the transfer.
            }else requireOK(p.project.user===user(),"route");
            return {};
        }
        if(op==="import"){
            const link=v.route;
            requireOK(link&&!v.started&&p.origin?.machine&&valid(p.origin.id)&&p.data?.id===p.origin.id,"stale");
            v.started=true;
            const remote=link.machine!==machine();
            if(remote)await this.env.connect(link);
            else requireOK(map.allowed(link.cwd)&&!map.isNeutral(link.cwd),"project");
            const cwd=remote?makeLink(map,link):link.cwd;
            const receipt={origin:p.origin,tx:v.tx,at:Date.now(),cwd};
            v.target=await importThread(this.call,path.join(this.dir,"input"),p.data,cwd,id=>{
                this.lock(v.s,v,id);save(this.path(id),receipt);
            });
            if(remote||this.env.enabled)await this.call("thread/settings/update",{threadId:v.target.id,cwd});
            return v.target;
        }
        if(op==="verify"){
            await this.verify(v,p.target?"target":"source");
            if(p.target&&isAnchor(v.target.cwd))await this.env.connect(readLink(map,v.target.cwd));
            return {};
        }
        if(op==="archive"||op==="rollbackTarget"){
            const which=op==="archive"?"source":"target",t=await this.verify(v,which);
            requireOK(!v[which].attempted,"uncertain");
            v[which].attempted=true;
            try{await this.call("thread/archive",{threadId:t.id});}
            catch(e){v[which].rejected=e.rejected===true;throw e;}
            const {thread}=await this.call("thread/read",{threadId:t.id,includeTurns:false});
            requireOK(thread?.id===t.id&&isArchived(thread),"uncertain");
            v[which].archived=true;return {id:t.id};
        }
        if(op==="restore"){
            const a=v.source;
            requireOK(a&&!a.restored&&this.locks.get(a.id)===v.s,"stale");
            if(!a.attempted){
                await this.verify(v,"source");
                return {id:a.id};
            }
            const {thread}=await this.call("thread/read",{threadId:a.id,includeTurns:false});
            requireOK(thread?.id===a.id&&same(thread.cwd,a.cwd),"changed");
            if(isArchived(thread)){
                a.restored=true;
                const r=await this.call("thread/unarchive",{threadId:a.id});
                requireOK(r.thread?.id===a.id&&!isArchived(r.thread),"uncertain");
            }else requireOK(a.rejected,"uncertain");
            return {id:a.id};
        }
        throw Error("stale");
    }
}
module.exports={MoveHost,failure};
