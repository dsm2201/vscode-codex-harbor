"use strict";
// Runs as the signed-in desktop user. The proxy may exit with SSH, the
// owner of the actual Codex process stays until that user's last turn ends.
const fs=require("node:fs"),path=require("node:path"),net=require("node:net");
const {spawn}=require("node:child_process");
const {createInterface,stringify}=require("./rpcLines");
const {randomBytes,createHash,randomUUID}=require("node:crypto");
const {Runtime,audit,crashLimit,idleThreads}=require("./deskRuntime");
const upgrade=require("./ownerUpgrade");
const harbor=upgrade.version();
const {resolveCodex}=require("./codexInstall");
const {sameFolder}=require("./deskActivity");
const {summary:compactionSummary,isExhaustion}=require("./compaction");
const {homedir}=require("node:os");
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const idOf=p=>p?.threadId??p?.thread?.id??p?.conversationId;
const tell=(socket,data)=>{
    if(!socket?.writable)return;
    if(socket.chats&&socket.writableLength>64*1024*1024){socket.destroy();return;}
    socket.write(stringify(data)+"\n");
};
const fail=(s,id,message)=>tell(s,{id,error:{code:-32000,message}});
const manual=new Set(["item/commandExecution/requestApproval","item/fileChange/requestApproval","item/tool/requestUserInput","item/permissions/requestApproval","mcpServer/elicitation/request","item/plan/requestImplementation","item/tool/requestOptionPicker","item/tool/requestSetupCodexContextPicker","applyPatchApproval","execCommandApproval"]);

class Owner {
    constructor(send,memoryDir,projects){
        this.send=send;this.harbor=harbor;this.generation=0;
        this.projects=projects;
        this.voice=new (require("./deskVoice").DeskVoice)(this);
        this.binding=new Set();
        this.archiving=new Set();
        this.clients=new Set();this.jobs=new Map();this.requests=new Map();this.seen=new Map();
        this.calls=new (require("./callLog").CallLog)(memoryDir,(threadId,rows)=>{
            for(const s of this.clients)if(s.ready&&s.mobile&&s.chats.has(threadId))
                tell(s,{method:"handoff/callMark",params:{threadId,event:rows.at(-1)}});
        });
        this.feed=new (require("./deskFeed").DeskFeed)(memoryDir);
        this.experience=new (require("./chatDirectory").Experience)(memoryDir,projects);
        this.outcomes=new (require("./outcomes").Outcomes)(projects,(key,cwd,fields)=>{
            this.experience.record(key,cwd,[],[require("./chatDirectory").decisionHash(fields)]);
        });
        this.exchange=new (require("./exchange").Exchange)(memoryDir);
        this.active=new Map();this.pendingInit=[];this.serial=0;this.closedTurns=new Set();
        this.metadata=new Map();this.finished=new Map();
        this.external=new Map();
        this.sessionFiles=new WeakMap();
        this.meterReadings=new WeakMap();
        this.restoring=new Map();
        if(memoryDir&&projects?.dir){
            this.migration=new (require("./moveHost").MoveHost)(this);
            this.send=m=>this.migration.dispatch(m,send);
        }
        if(memoryDir){
            const {Continuity}=require("./continuity");
            this.memory=new Continuity({dir:memoryDir,projects,
                call:(method,params)=>this.call(method,params),
                paused:()=>this.runtime?.switching||this.runtime?.broken,
                busy:k=>this.binding.has(k)||this.migration?.reserved(k)||this.running(k)||[...this.requests.values()].some(r=>r.key===k)||
                    [...this.jobs.values()].some(j=>j.key===k&&j.method.startsWith("thread/queue/")),
                settings:key=>this.metadata.get(key),
                notify:(threadId,data)=>{
                    for(const s of this.clients)if(s.ready&&s.watched?.has(threadId)&&s.chats.has(threadId))
                        tell(s,{method:"handoff/progress",params:{threadId,...data}});
                }
            });
        }
    }
    projectChanged(key,cwd){
        const meta=this.metadata.get(key);
        if(meta)meta.cwd=cwd;
        this.memory?.rebind(key,cwd);
        for(const s of this.clients){
            if(s.folders?.has(key))s.folders.set(key,{cwd});
            if(s.ready&&!s.mobile&&(s.chats.has(key)||s.monitor))
                tell(s,{method:"handoff/project",params:{threadId:key,cwd}});
        }
    }
    async project(s,method,p){
        const map=this.projects;
        if(!s.mobile||!map)throw Error("project");
        if(method==="handoff/project/list")return map.list();
        if(this.runtime?.broken||this.runtime?.switching)throw Error("busy");
        if(method==="handoff/project/new"){
            const cwd=p.name?map.create(p.root,p.name):map.list().items.find(i=>i.cwd===p.cwd)?.cwd;
            if(!cwd)throw Error("project");
            const {thread:t,...meta}=await this.call("thread/start",{cwd,runtimeWorkspaceRoots:[cwd],ephemeral:false});
            if(!t?.id||t.ephemeral||!require("./chatProjects").same(cwd,t.cwd))throw Error("project");
            // Until the first history read an empty thread may have no rollout.
            // Never send a placeholder message to materialize it.
            const ready=await this.call("thread/read",{threadId:t.id,includeTurns:true});
            if(ready.thread?.id!==t.id||!require("./chatProjects").same(cwd,ready.thread.cwd))throw Error("project");
            map.bind(t.id,t.cwd,cwd);
            this.metadata.set(t.id,{...meta,cwd});
            return {id:t.id,cwd};
        }
        const key=p.threadId;
        if(method!=="handoff/project/bind"||!require("./chatProjects").valid(key)||
            !map.list().items.some(i=>i.cwd===p.cwd)||this.binding.has(key)||this.archiving.has(key))throw Error("project");
        this.binding.add(key);
        try{
            const {thread:t}=await this.call("thread/read",{threadId:key,includeTurns:false});
            if(t?.id!==key||!require("./chatProjects").same(t.cwd,p.previous)||
                !["idle","notLoaded"].includes(t.status?.type)||t.ephemeral)throw Error("stale");
            if(t.status.type==="idle"){
                const q=await this.call("thread/queue/list",{threadId:key});
                if(q?.data?.length!==0||q.nextCursor)throw Error("busy");
            }
            if(!this.clients.has(s)||this.running(key)||this.restoring.has(key)||this.memory.moves.has(key)||
                this.memory.summaries.has(key)||[...this.requests.values()].some(r=>r.key===key)||
                [...this.jobs.values()].some(j=>j.key===key)||!this.memory.canBind(key))throw Error("busy");
            if(t.status.type==="idle")
                await this.call("thread/settings/update",{threadId:key,cwd:p.cwd,runtimeWorkspaceRoots:[p.cwd]});
            const cwd=map.bind(key,t.cwd,p.cwd);
            this.projectChanged(key,cwd);
            return {id:key,cwd};
        }finally{this.binding.delete(key);}
    }
    async archivePrevious(s,{threadId:key,next,cwd}){
        const memory=this.memory,d=memory?.rows.get(key),receipt=memory?.recent.get(d);
        if(!s.mobile||!receipt||!receipt.source||receipt.next!==next||key===next||!sameFolder(d.cwd,cwd))
            return {archived:false};
        const ids=[key,next];
        const safe=()=>this.clients.has(s)&&!memory.paused()&&memory.rows.get(key)===d&&
            memory.recent.get(d)===receipt&&d.next===next&&Date.now()-receipt.at<120000&&
            ids.every(id=>!memory.busy(id)&&!this.restoring.has(id)&&!memory.moves.has(id)&&
                !memory.summaries.has(id)&&!this.archiving.has(id))&&
            [...this.clients].some(c=>c.ready&&!c.mobile&&ids.every(id=>c.chats.has(id)&&c.watched?.has(id)))&&
            ![...this.jobs.values()].some(j=>j.key===key);
        if(!safe())return {archived:false};
        // A new turn in the source invalidates the receipt, even while we recheck history.
        const [from,to,queue,[last],[summary]]=await Promise.all([
            memory.read(key),memory.read(next),this.call("thread/queue/list",{threadId:key}),
            memory.history(key),memory.history(next)
        ]);
        // Codex leaves an exhausted source in systemError. Match both the observed
        // failure and the final turn read back from Codex before retiring that chat.
        const stopped=d.compaction?.exhausted===true
            ? ["idle","systemError"].includes(from.status?.type)&&d.turn===receipt.source&&isExhaustion(last)
            : from.status?.type==="idle";
        if(!safe()||!stopped||to.status?.type!=="idle"||[from,to].some(t=>t.ephemeral||!sameFolder(t.cwd,cwd))||
            queue?.data?.length!==0||queue.nextCursor||last?.id!==receipt.source||last.status==="inProgress"||
            summary?.id!==receipt.summary||summary.status!=="completed")return {archived:false};
        // Consume before dispatch. Never replay a write after losing its reply.
        memory.recent.delete(d);
        this.archiving.add(key);
        try{
            await this.call("thread/archive",{threadId:key});
            return {archived:true,threadId:key,next};
        }finally{this.archiving.delete(key);}
    }
    projectParams(s,method,p,key){
        const map=this.projects;
        if(!map||!p)return p;
        if(method==="thread/start"&&!s.mobile&&!p.ephemeral){
            const cwd=map.neutral();
            if(cwd)return {...p,cwd,runtimeWorkspaceRoots:[cwd]};
        }
        if(!key||!["turn/start","thread/resume","thread/settings/update"].includes(method))return p;
        if(this.binding.has(key))throw Error("busy");
        let cwd=this.metadata.get(key)?.cwd||s.folders?.get(key)?.cwd;
        if(method==="turn/start"&&map.isNeutral(cwd)&&!this.running(key)&&!map.binding(key)){
            const target=map.resolve(p.input);
            if(target){
                cwd=map.bind(key,cwd,target);
                this.projectChanged(key,cwd);
            }
        }
        if(!cwd&&!map.binding(key)&&!p.path&&!p.history){
            const {cwd:ignored,runtimeWorkspaceRoots:roots,...rest}=p;
            return rest;
        }
        return map.prepare(method,p,cwd);
    }
    call(method,params){
        const keyForArchive=(method==="thread/archive"||method==="thread/unarchive")&&params?.threadId;
        if(method==="thread/resume"&&this.projects)params=this.projects.prepare(method,params);
        return new Promise((resolve,reject)=>{
            const id="memory:"+ ++this.serial;
            const timer=setTimeout(()=>{this.external.delete(id);reject(Error("timeout"));},25000);
            this.external.set(id,m=>{
                clearTimeout(timer);
                if(keyForArchive&&!m.error){
                    try{require("./threadHistory").note(this.memory?.dir,keyForArchive,method==="thread/archive"?"archive":"restore");}catch{}
                }
                if(m.error)reject(Object.assign(Error(method),{rejected:true}));
                else try{resolve(this.projects?.result(method,m.result)??m.result);}catch{reject(Error("project"));}
            });
            this.send({id,method,params});
        });
    }
    join(s){
        this.generation++;
        this.clients.add(s);s.chats=new Set();s.ready=false;
    }
    leave(s){
        this.voice.leave(s);
        this.generation++;
        this.clients.delete(s);
        this.exchange.disconnect(s);
        this.migration?.leave(s);
        // A lost history page has no side effects and no remaining reader.
        // Other requests may have mutated state. Keep waiting for their replies.
        for(const [id,r] of this.jobs)if(r.s===s){
            if(r.method==="thread/turns/list"||r.method==="thread/items/list")this.jobs.delete(id);
            else r.s=null;
        }
        this.pendingInit=this.pendingInit.filter(r=>r.s!==s);
        for(const [id,r] of this.requests){
            if(!r.sent.delete(s)||r.sent.size||manual.has(r.msg.method))continue;
            // A disconnected IDE tool could already have side effects. An
            // explicit error is safer than executing it again on a new client.
            this.requests.delete(id);
            this.send({id,error:{code:-32000,message:"Desktop connection lost. Verify tool state before retrying."}});
        }
    }
    get busy(){return !!(this.voice.current||this.binding.size||this.migration?.operations.size||this.memory?.moves.size||this.memory?.summaries.size||this.active.size||
        this.requests.size||this.external.size||this.jobs.size||this.initializing);}
    async restore(s,id,key,cwd){
        try{
            const info=s.folders?.get(key);
            if(!info||!sameFolder(info.cwd,cwd))throw Error();
            if(!this.restoring.has(key)){
                const job=(async()=>{
                    let thread;
                    try{
                        ({thread}=await this.call("thread/read",{threadId:key,includeTurns:false}));
                        if(thread?.id!==key||!sameFolder(thread.cwd,cwd)||this.running(key))throw Error();
                    }catch(error){this.restoring.delete(key);throw error;}
                    if(thread.status?.type==="notLoaded"){
                        const {thread:t,...meta}=await this.call("thread/resume",{threadId:key,excludeTurns:true})
                            .catch(error=>{if(this.restoring.get(key)===job)job.uncertain=true;throw error;});
                        if(t?.id!==key||!sameFolder(t.cwd,cwd)||t.status?.type!=="idle")throw Error();
                        this.metadata.set(key,{...meta,cwd:t.cwd});
                    }else if(thread.status?.type!=="idle"){this.restoring.delete(key);throw Error();}
                    this.restoring.delete(key);
                })();
                this.restoring.set(key,job);
            }
            await this.restoring.get(key);
            if(!this.clients.has(s)||!s.chats.has(key))throw Error();
            tell(s,{id,result:{active:this.active.get(key)||null,finished:this.finished.get(key)||null,protocol:1,restored:true}});
        }catch{fail(s,id,"Не удалось подтвердить восстановление чата. Проверьте историю.");}
    }
    reject(s,id,message){if(id!==undefined)fail(s,id,message);}
    runtimeState(info){
        for(const s of this.clients)if(s.monitor)tell(s,{method:"handoff/runtime",params:info});
    }
    running(key){return this.voice.owns(key)||this.turnRunning(key);}
    turnRunning(key){
        return this.active.has(key)||[...this.jobs.values()].some(j=>j.method==="turn/start"&&j.key===key);
    }
    deliver(s,r){
        if(!s?.ready||r.sent.has(s)||!s.chats.has(r.key))return;
        if(!manual.has(r.msg.method)&&(s.mobile||r.sent.size))return;
        r.sent.add(s);tell(s,r.msg);
    }
    link(s,key){
        if(!s||!key)return;
        s.chats.add(key);
        for(const r of this.requests.values())if(r.key===key)this.deliver(s,r);
    }
    // Resolve only acknowledged successors within the same local family.
    // The fingerprint is opaque to the remote Desk and never includes credentials.
    async specialist(s,key,p){
        const dir=this.memory?.dir,history=require("./threadHistory");
        if(!dir||!s.mobile||!/^[a-f\d-]{36}$/i.test(key)||!s.ready)throw Error("scope");
        const epoch=this.accountEpoch||0;
        const id=history.successor(dir,key)||key;
        const [{thread:t},{account:a}]=await Promise.all([
            this.call("thread/read",{threadId:id,includeTurns:false}),
            this.call("account/read",{refreshToken:false})
        ]);
        if(!a?.type||!(a.email||a.accountId||a.id)||t?.id!==id||!t.cwd||t.ephemeral||t.archived||path.win32.basename(path.win32.dirname(t.path||""))==="archived_sessions"||
            history.families(dir,[{id}])[id]?.leftAt||this.binding.has(id)||
            this.migration?.reserved(id)||this.runtime?.broken||this.archiving.has(id)||
            epoch!==(this.accountEpoch||0)||!this.clients.has(s)||this.runtime?.switching||
            (history.successor(dir,key)||key)!==id)throw Error("changed");
        const {associations,fingerprint}=require("./chatDirectory");
        const related=associations(this.projects?.dir||dir);
        const group=history.families(dir,[{id}])[id]?.group;
        if(related.get(group)?.previous||related.get(createHash("sha256").update(id).digest("hex"))?.previous)throw Error("history");
        const profile=fingerprint(dir,a);
        if(p.profile&&p.profile!==profile||p.cwd&&!sameFolder(t.cwd,p.cwd))throw Error("profile");
        if(p.reveal===true){
            if(!p.profile||!p.cwd||id!==key||!s.chats.has(id))throw Error("tab");
            require("./model").save(path.join(dir,"specialist-tabs",randomUUID()+".json"),{id,cwd:t.cwd,at:Date.now()});
        }
        return {id,profile,cwd:t.cwd,active:this.active.get(id)||null,
            title:String(t.name||t.preview||"Чат").replace(/\s+/g," ").slice(0,100)};
    }
    async columnInfo(s,key){
        // Read through the owner that actually serves this tab. Do not start
        // another watch, resume a session or change its compaction policy.
        if(!s.mobile||!s.chats.has(key))throw Error("scope");
        const identity=this.accountEpoch||0;
        if(!this.columnStatus||this.columnStatus.until<Date.now()){
            const task=require("./deskStatus").status((method,params)=>this.call(method,params));
            this.columnStatus={until:Date.now()+45000,task};
        }
        const [profile,{thread}]=await Promise.all([this.columnStatus.task,
            this.call("thread/read",{threadId:key,includeTurns:false})]);
        if(thread?.id!==key||!thread.cwd||thread.ephemeral)throw Error("thread");
        const meta=this.metadata.get(key);
        const row=this.memory?.rows.get(key);
        let contextPercent=sameFolder(row?.cwd,thread.cwd)?row?.contextPercent:undefined;
        if(contextPercent==null&&thread.path){
            const usage=this.meterReadings.get(meta)||await require("./sessionUsage").readUsage(thread.path,key,process.env.HANDOFF_PROFILE_HOME);
            contextPercent=usage?.contextPercent;
        }
        const next=this.memory?.dir&&require("./threadHistory").successor(this.memory.dir,key);
        if(!s.chats.has(key)||identity!==(this.accountEpoch||0))throw Error("changed");
        return {profile,contextPercent,next,model:meta?.model||thread.model,effort:meta?.reasoningEffort||meta?.effort||thread.reasoningEffort};
    }
    async releaseMobile(s){
        if(this.clients.size>1)return "shared";
        const generation=this.generation,engine=this.runtime.current;
        const safe=()=>this.clients.has(s)&&this.clients.size===1&&generation===this.generation&&
            engine===this.runtime.current&&upgrade.free(this);
        if(!safe())return "busy";
        const deadline=Date.now()+5000;
        try{await idleThreads((m,p)=>engine.call(m,p,deadline),s.chats);}catch{return "busy";}
        if(!safe())return "busy";
        // A release only shortens the grace period on THIS socket's close.
        // Any subsequent client, command or turn cancels that permission.
        s.release={generation,engine};
        return "idle";
    }
    fromClient(s,m){
        this.generation++;
        if(!m||typeof m!=="object")return;
        const {id,method}=m,key=idOf(m.params);
        let p=m.params;
        if(!method){
            const r=this.requests.get(id);
            if(!r?.sent.has(s))return; // one answer across all viewers
            this.requests.delete(id);
            for(const other of r.sent)if(other!==s)tell(other,{method:"serverRequest/resolved",params:{threadId:r.key,requestId:id}});
            this.send(m);
            return;
        }
        if(method==="initialize"){
            s.mobile=p?.clientInfo?.name==="handoff_desk";
            if(this.migration&&p)m={...m,params:p={...p,capabilities:{...p.capabilities,experimentalApi:true}}};
            if(this.init)return tell(s,{id,result:this.init});
            if(this.initializing){this.pendingInit.push({s,id});return;}
            this.initializing=true;this.initParams=p;
        }else if(method==="initialized"){
            if(!this.init)return;
            s.ready=true;
            if(!this.started){this.started=true;this.send(m);}
            return;
        }else if(!s.ready)return fail(s,id,"Сначала откройте подключение к Desk.");
        if(method==="handoff/windowUpdate"){
            if(!s.mobile||!this.runtime?.file||id===undefined)return fail(s,id,"Откройте Harbor.");
            const handle=async()=>{
                const file=this.runtime.file;
                const current=()=>this.clients.has(s)&&this.runtime?.file===file&&!this.runtime.broken&&!this.runtime.switching;
                if(!current())throw Error("scope");
                const busy=()=>this.busy||this.restoring.size||this.archiving.size;
                if(p?.op==="reload"){
                    if(busy())return {state:"busy"};
                    const deadline=Date.now()+10000;
                    try{await idleThreads((m,q)=>this.runtime.current.call(m,q,deadline));}
                    catch{return {state:"busy"};}
                    if(!current()||busy())return {state:"busy"};
                }
                return require("./windowUpdate").request(file,p,!!busy());
            };
            void handle().then(result=>tell(s,{id,result}),()=>fail(s,id,"Не удалось проверить окно Harbor."));
            return;
        }
        if(method==="handoff/specialists"){
            if(id!==undefined)void require("./chatDirectory").page(this,s,p||{}).then(result=>tell(s,{id,result}),
                ()=>fail(s,id,"Не удалось обновить список чатов."));
            return;
        }
        if(method==="handoff/specialist"){
            if(id!==undefined)void this.specialist(s,key,p).then(result=>tell(s,{id,result}),
                ()=>fail(s,id,"Проверьте профиль и привязку специалиста."));
            return;
        }
        if(method==="handoff/voice"){
            if(id!==undefined)void this.voice.request(s,p||{}).then(result=>tell(s,{id,result}),
                ()=>fail(s,id,"Не удалось подключить голос."));
            return;
        }
        if(typeof method==="string"&&method.startsWith("thread/realtime/")&&!this.voice.raw(s,method,key))
            return this.reject(s,id,"Уже идёт звонок или нет доступа.");
        if(this.voice.owns(key)&&["thread/archive","thread/rollback","thread/compact/start","thread/settings/update"].includes(method))
            return this.reject(s,id,"Сначала завершите звонок.");
        if(method==="handoff/move"){
            if(!this.migration||!s.mobile||!p)return fail(s,id,"Для переноса обновите Harbor на обоих ПК.");
            void this.migration.request(s,p).then(value=>tell(s,{id,result:{value}}),
                e=>tell(s,{id,result:{error:require("./moveHost").failure(e)}}));
            return;
        }
        if(this.migration?.reserved(key)&&/^(turn\/|thread\/(?!read$|turns\/list$|queue\/list$|items\/|unsubscribe$)|handoff\/(continue|project\/bind))/.test(method))
            return fail(s,id,"Чат участвует в переносе. Дождитесь окончания операции.");
        if(key&&this.migration&&["handoff/project/bind","thread/fork","thread/environment/attach"].includes(method)&&
            require("./remoteWorkspace").isAnchor(this.metadata.get(key)?.cwd||p.previous||s.folders?.get(key)?.cwd))
            return fail(s,id,"Для смены компьютера или папки используйте перенос в Harbor.");
        if(method==="handoff/exchange"){
            if(!s.mobile||!s.folders?.has(key)||this.migration?.reserved(key))
                return fail(s,id,"Откройте доступный чат на компьютере назначения.");
            try{return tell(s,{id,result:this.exchange.handle(s,p)});}
            catch(e){return fail(s,id,e.code?"Проверьте папку обмена и имя файла.":e.message);}
        }
        if(method==="handoff/column"){
            void this.columnInfo(s,key).then(result=>tell(s,{id,result}),()=>fail(s,id,"Обновите данные чата."));
            return;
        }
        if(method==="handoff/overview"){
            if(!s.mobile)return fail(s,id,"Откройте Harbor.");
            return tell(s,{id,result:this.feed.overview(this)});
        }
        if(method==="handoff/release"){
            if(!s.mobile||!this.runtime||id===undefined)return fail(s,id,"Откройте Harbor.");
            void this.releaseMobile(s).then(state=>tell(s,{id,result:{state}}),()=>tell(s,{id,result:{state:"busy"}}));
            return;
        }
        if(method==="handoff/runtime"&&this.runtime){
            s.monitor=true;
            return tell(s,{id,result:{...this.runtime.info,upgrade:this.runtime.upgrade}});
        }
        if(method==="handoff/archivePrevious"){
            void this.archivePrevious(s,p||{}).then(result=>tell(s,{id,result}),
                ()=>fail(s,id,"Архивирование не подтверждено. Проверьте список чатов."));
            return;
        }
        if(typeof method==="string"&&method.startsWith("handoff/project/")){
            void this.project(s,method,p||{}).then(result=>tell(s,{id,result}),
                ()=>fail(s,id,"Проект не изменён или результат не подтверждён. Проверьте папку и состояние чата."));
            return;
        }
        if(method==="handoff/watch"||method==="handoff/continue"){
            const info=this.metadata.get(key)||s.folders?.get(key);
            if(!this.memory||!key||!s.chats.has(key)||!info?.cwd)return fail(s,id,"Сначала откройте чат в Desk.");
            try{
                s.watched??=new Set();
                if(method==="handoff/watch"){
                    const threshold=p.compactAt??p.threshold;
                    if(threshold===0)s.watched.delete(key);else s.watched.add(key);
                    const row=this.memory.watch({id:key,cwd:info.cwd},threshold);
                    const file=row&&p.history===true&&this.sessionFiles.get(info);
                    const compaction=row?compactionSummary(row):undefined;
                    tell(s,{id,result:{ok:true,contextPercent:row?.contextPercent,compaction,history:!!file}});
                    // This snapshot is for the meter only. It must not arm a move
                    // on reopening an old conversation or block the editor.
                    if(file)void require("./sessionUsage").readUsage(file,key,process.env.HANDOFF_PROFILE_HOME).then(snapshot=>{
                        if(snapshot&&this.metadata.get(key)===info)this.meterReadings.set(info,snapshot);
                        if(snapshot&&this.clients.has(s)&&s.watched?.has(key)&&s.chats.has(key)&&this.metadata.get(key)===info)
                            tell(s,{method:"handoff/progress",params:{threadId:key,state:"history",baseline:compaction.count,...snapshot}});
                    });
                    return;
                }else if(s.watched.has(key))void this.memory.move(key,true);
                else return fail(s,id,"Автоперенос отключён.");
                tell(s,{id,result:{ok:true}});
            }catch{fail(s,id,"Не удалось открыть журнал проекта.");}
            return;
        }
        if(method==="handoff/attach"){
            if(!key)return fail(s,id,"Нет чата.");
            if(p.restore&&!this.running(key)){
                if(!sameFolder(s.folders?.get(key)?.cwd,p.cwd))return fail(s,id,"Папка чата не подтверждена.");
                this.link(s,key);void this.restore(s,id,key,p.cwd);return;
            }
            tell(s,{id,result:{active:this.active.get(key)||null,finished:this.finished.get(key)||null,protocol:1}});
            this.link(s,key);return;
        }
        if(method==="thread/unsubscribe"){
            this.voice.leave(s,key);
            s.chats.delete(key);s.watched?.delete(key);
            // A tab can close without closing its shared transport. Retire
            // this viewer's manual prompts, preserving the original request.
            for(const r of this.requests.values())if(r.key===key&&manual.has(r.msg.method))r.sent.delete(s);
            for(const j of this.jobs.values())if(j.s===s&&j.key===key)j.detached=true;
            if(this.running(key)||[...this.clients].some(c=>c.chats.has(key))||
                [...this.requests.values()].some(r=>r.key===key))
                return tell(s,{id,result:{status:"unsubscribed"}});
        }
        if(this.archiving.has(key)&&["turn/start","turn/steer","thread/rollback","thread/queue/add","thread/queue/start",
            "thread/archive","thread/unarchive","thread/compact/start","thread/settings/update","thread/resume"].includes(method))
            return fail(s,id,"Чат архивируется. Открой продолжение.");
        if((this.memory?.moves.has(key)||this.memory?.summaries.has(key))&&
            ["turn/start","turn/steer","thread/rollback","thread/queue/add","thread/queue/start","thread/archive","thread/compact/start"].includes(method))
            return fail(s,id,"Handoff переносит контекст. Сохрани сообщение до завершения.");
        if(this.binding.has(key)&&["turn/start","turn/steer","thread/queue/add","thread/queue/start","thread/resume","thread/compact/start"].includes(method))
            return fail(s,id,"Меняется проект чата. Запрос не отправлен.");
        let nonce;
        if(["turn/start","turn/steer","thread/queue/add"].includes(method)){
            if(this.restoring.has(key))return fail(s,id,"Чат ещё не восстановлен. Запрос не отправлен.");
            nonce=p.clientUserMessageId&&key+"/"+p.clientUserMessageId;
            if(nonce&&this.seen.has(nonce))return fail(s,id,"Запрос уже отправлен. Проверьте историю.");
            if(method==="turn/start"&&this.turnRunning(key))
                return fail(s,id,"Этот чат уже работает. Используйте уточнение или очередь.");
        }
        try{p=this.projectParams(s,method,p,key);m={...m,params:p};}
        catch{return this.reject(s,id,"Папка чата не подтверждена. Проверьте привязку в «Проекты». Запрос не отправлен.");}
        if(nonce){
            this.seen.set(nonce,Date.now());
            if(this.seen.size>1024)this.seen.delete(this.seen.keys().next().value);
        }
        if(method==="turn/start")this.link(s,key);
        if(id===undefined){this.send(m);return;}
        const proxy="desk:"+ ++this.serial;
        if(method==="thread/resume"&&(this.active.has(key)||this.voice.owns(key))&&this.metadata.has(key)){
            this.jobs.set(proxy,{s,id,method,key,attach:true,at:Date.now()});
            this.send({id:proxy,method:"thread/read",params:{threadId:key,includeTurns:!p.excludeTurns}});
            return;
        }
        const policy={};
        if(method==="turn/start"){
            if(typeof p.model==="string")policy.model=p.model;
            if(typeof p.effort==="string")policy.reasoningEffort=p.effort;
            if(p.sandboxPolicy)policy.sandbox=p.sandboxPolicy;
            if(p.approvalPolicy)policy.approvalPolicy=p.approvalPolicy;
            if(p.permissions)policy.sandbox=null;
        }
        this.jobs.set(proxy,{s,id,method,key,policy,at:Date.now(),callHistory:method==="thread/turns/list"&&p?.itemsView!=="notLoaded"});
        this.send({...m,id:proxy});
    }
    fromCodex(m){
        if(m?.method==="account/updated"||m?.method==="account/rateLimits/updated"){
            this.columnStatus=null;
            if(m.method==="account/updated")this.accountEpoch=(this.accountEpoch||0)+1;
        }
        if(m?.method==="turn/started"||m?.method==="account/updated"||m?.method&&m.id!==undefined)this.generation++;
        if(!m.method){
            const internal=this.external.get(m.id);
            if(internal){this.external.delete(m.id);internal(m);return;}
            const job=this.jobs.get(m.id);if(!job)return;
            this.jobs.delete(m.id);
            const {s,id,method,key}=job,r=m.result;
            if(method==="thread/realtime/start"&&m.error)this.voice.rejected(s,key);
            try{this.projects?.result(method,r);}
            catch{return fail(s,id,"Изменилась папка проекта. Проверьте привязку в «Проекты».");}
            if(s?.mobile&&method==="thread/list"&&this.memory&&Array.isArray(r?.data)){
                const history=require("./threadHistory");
                r.harborFamilies=history.families(this.memory.dir,r.data);
                r.harborTimeline=history.timeline(this.memory.dir,r.data);
                if(this.migration)for(const t of r.data){
                    try{t.harborProject=require("./remoteWorkspace").readLink(this.projects,t.cwd);}
                    catch{t.harborProject={unavailable:true};}
                }
            }
            if(key&&!m.error&&(method==="thread/archive"||method==="thread/unarchive")){
                try{require("./threadHistory").note(this.memory?.dir,key,method==="thread/archive"?"archive":"restore");}catch{}
            }
            if(job.attach&&r?.thread)m.result={...this.metadata.get(key),thread:r.thread};
            if(s&&method==="thread/read"&&r?.thread?.id===key&&r?.thread?.cwd){
                s.folders??=new Map();
                if(s.folders.size>=128)s.folders.delete(s.folders.keys().next().value);
                s.folders.set(key,{cwd:r.thread.cwd});
                // A late resume result may have missed its deadline. A fresh
                // read can prove completion without sending the request twice.
                if(r.thread.status?.type==="idle"&&this.restoring.get(key)?.uncertain)
                    this.restoring.delete(key);
            }
            if(!job.attach&&["thread/start","thread/resume","thread/fork"].includes(method)&&r?.thread?.id){
                const {thread,...metadata}=r;
                if(!thread.ephemeral)this.feed.name(thread);
                this.restoring.delete(thread.id);
                if(this.metadata.size>=128)this.metadata.delete(this.metadata.keys().next().value);
                this.metadata.set(thread.id,{...metadata,cwd:thread.cwd||metadata.cwd});
                if(thread.path&&!thread.ephemeral)this.sessionFiles.set(this.metadata.get(thread.id),thread.path);
            }
            if(method==="turn/start"&&!m.error&&job.policy&&this.metadata.has(key))
                Object.assign(this.metadata.get(key),job.policy);
            if(method==="initialize"){
                this.initializing=false;
                if(!m.error)this.init=r;
                for(const other of this.pendingInit)tell(other.s,{...m,id:other.id});
                this.pendingInit=[];
            }
            if(method==="turn/start"&&r?.turn?.id&&!this.closedTurns.has(r.turn.id)&&
                !["failed","completed","interrupted"].includes(r.turn.status))
                this.active.set(key,r.turn.id);
            if(key&&m.result&&(job.callHistory||method==="thread/resume"&&m.result.thread?.turns?.length)){
                const calls=this.calls.read(key);
                if(calls.length)m.result={...m.result,harborCalls:calls};
            }
            tell(s,{...m,id});
            if(!job.detached&&!m.error&&["thread/start","thread/resume","thread/fork"].includes(method))this.link(s,r?.thread?.id||key);
            return;
        }
        const p=m.params;
        let key=idOf(p);
        if(m.method==="thread/archived"||m.method==="thread/unarchived"){
            try{require("./threadHistory").note(this.memory?.dir,key,m.method==="thread/archived"?"archive":"restore");}catch{}
        }
        if(this.voice.event(m,key,tell))return;
        // Learning cannot affect routing, task execution or confirmation.
        if(key&&m.id===undefined)try{this.experience.event(key,this.metadata.get(key)?.cwd,m);}catch{}
        if(key&&m.id===undefined)try{this.outcomes.event(key,this.metadata.get(key)?.cwd,m);}catch{}
        if(m.id!==undefined){
            if(!key){
                const s=[...this.clients].find(v=>v.ready&&!v.mobile);
                if(s){this.requests.set(m.id,{msg:m,key,sent:new Set([s])});tell(s,m);}
                else this.send({id:m.id,error:{code:-32601,message:"Desktop client required"}});
                return;
            }
            const request={msg:m,key,sent:new Set()};
            if(manual.has(m.method))this.feed.note(key,"question",p.turnId||this.active.get(key),m.id);
            this.requests.set(m.id,request);
            for(const s of this.clients)this.deliver(s,request);
            if(!request.sent.size&&!manual.has(m.method)){
                this.requests.delete(m.id);
                this.send({id:m.id,error:{code:-32601,message:"Desktop client required"}});
            }
            return;
        }
        if(m.method==="turn/started"&&key&&p.turn?.id)this.active.set(key,p.turn.id);
        if(m.method==="turn/completed"&&key&&["completed","failed"].includes(p?.turn?.status))
            this.feed.note(key,p.turn.status==="failed"?"failed":"done",p.turn.id);
        if(m.method==="turn/completed"||m.method==="thread/closed"){
            const tid=p?.turn?.id;
            if(tid&&key){
                if(this.finished.size>=128)this.finished.delete(this.finished.keys().next().value);
                this.finished.set(key,tid);
            }
            if(tid){this.closedTurns.add(tid);if(this.closedTurns.size>256)this.closedTurns.delete(this.closedTurns.values().next().value);}
            if(!tid||this.active.get(key)===tid)this.active.delete(key);
            for(const [i,r] of this.requests)if(r.key===key&&(!tid||!r.msg.params?.turnId||r.msg.params.turnId===tid))this.requests.delete(i);
        }
        if(m.method==="serverRequest/resolved"){
            const request=this.requests.get(p?.requestId);
            if(request?.key&&key&&request.key!==key)return;
            if(request?.key&&!key){
                key=request.key;
                m={...m,params:{...p,threadId:key}};
            }
            this.requests.delete(p?.requestId);
        }
        try{this.memory?.event(m);}catch{if(key)this.memory?.notify(key,{state:"storage",at:Date.now()});}
        for(const s of this.clients)if(s.ready&&(!key||s.chats.has(key)||m.method==="thread/started"))tell(s,m);
    }
}

function location(env=process.env){
    const session=env.HANDOFF_SESSION;
    if(!/^[1-9]\d{0,8}$/.test(session||""))throw Error("Interactive session required");
    const profile=path.resolve(env.HANDOFF_PROFILE_HOME||path.join(homedir(),".codex")).toLowerCase();
    const key=createHash("sha256").update("v1:"+session+":"+profile).digest("hex").slice(0,32);
    return path.join(env.LOCALAPPDATA,"CodexHandoff","active",key+".json");
}
const pipeName=key=>"\\\\.\\pipe\\CodexHandoffDesk-"+key;
function existing(file){
    try{
        const r=JSON.parse(fs.readFileSync(file,"utf8"));
        if(!/^[a-f0-9]{64}$/.test(r.pipe)||!/^[a-f0-9]{64}$/.test(r.auth)||!(Number.isSafeInteger(r.pid)&&r.pid>0))return;
        process.kill(r.pid,0);return r;
    }catch{}
}
function serve(standby=false){
    const file=location(),env={...process.env};
    const args=["app-server"];
    if(env.HANDOFF_PROFILE_HOME){
        env.CODEX_HOME=env.HANDOFF_PROFILE_HOME;
        args.unshift("-c","sqlite_home="+JSON.stringify(path.join(homedir(),".codex").replaceAll("\\","/")),"-c",'cli_auth_credentials_store="file"');
    }else delete env.CODEX_HOME;
    const token=()=>randomBytes(32).toString("hex");
    const record={pipe:token(),auth:token(),pid:process.pid,runtime:2,jsonLines:true,harbor};
    let runtime,owner,manager,last=Date.now(),retiring=false;
    function retire(){
        retiring=true;server.close();
        for(const c of owner.clients)c.end();
        owner.migration?.env.close();runtime.stop();
        setTimeout(()=>process.exit(0),200);
    }
    const server=net.createServer(s=>{
        s.on("error",()=>s.destroy());
        s.setTimeout(4000,()=>s.destroy());
        let joined=false;
        const input=createInterface({input:s,crlfDelay:Infinity});
        input.on("error",()=>s.destroy());
        input.on("line",line=>{
            if(!joined){
                const [auth,wanted]=line.split(" ");
                if(retiring||standby||auth!==record.auth)return s.destroy();
                manager.request(wanted);
                s.setTimeout(0);owner.join(s);joined=true;last=Date.now();s.write("READY\n");runtime.check();return;
            }
            if(retiring)return s.destroy();
            try{runtime.input(s,JSON.parse(line));}catch{s.destroy();}
        });
        s.on("close",()=>{
            if(!joined)return;
            const release=s.release?.generation===owner.generation&&s.release.engine===runtime.current;
            owner.leave(s);last=Date.now();
            if(release&&!retiring&&!manager.attempting&&!owner.clients.size&&upgrade.free(owner)){
                clean();retire();
            }
        });
    });
    function clean(){
        try{
            if(existing(file)?.pipe!==record.pipe)return;
            try{fs.unlinkSync(file+".runtime");}catch{}
            fs.unlinkSync(file);
        }catch{}
    }
    process.on("exit",clean);
    // The parent publishes our record only after the private read-only
    // check succeeds. Never claim a second owner or serve a speculative RPC.
    const offer=standby&&new Promise(resolve=>process.once("message",resolve));
    if(standby){
        process.once("disconnect",()=>{
            if(existing(file)?.pipe!==record.pipe){runtime?.stop();process.exit(4);}
            standby=runtime.standby=false;
            runtime.info=undefined;
            runtime.status("ready","harborUpdate");
            last=Date.now();
        });
    }
    server.listen(pipeName(record.pipe),()=>{
        if(!standby&&!claim(file,record))return process.exit(0);
        const memoryDir=require("./threadHistory").journalDir(env.LOCALAPPDATA,env.HANDOFF_PROFILE_HOME);
        // Account profiles here use the same Windows user's sqlite_home.
        // Share only UUID -> folder. Journals and owners stay profile-specific.
        const projects=new (require("./chatProjects").ChatProjects)(path.dirname(memoryDir));
        owner=new Owner(m=>runtime.current.send(m),memoryDir,projects);
        runtime=owner.runtime=new Runtime(owner,{env,args,file,exit:()=>process.exit(0)});
        runtime.standby=standby;
        manager=upgrade.manager(owner,record,file,existing,retire);
        try{runtime.start();}catch{process.exit(4);}
        if(standby)void offer.then(async msg=>{
            if(msg?.file!==file)throw Error("profile");
            await upgrade.preflight(owner,msg.data);
            process.send(record);
        }).catch(error=>{
            const stage=["changed","profile","folder","rpc","unavailable"].includes(error?.message)?error.message:"start";
            audit(file,{state:"rejected",reason:"harborUpdate",target:harbor,stage});
            runtime.stop();process.exit(4);
        });
        const timer=setInterval(()=>{
            if(standby||retiring)return;
            runtime.check();
            void manager.check();
            if(runtime.switching||manager.attempting)return;
            if(owner.clients.size||owner.busy){last=Date.now();return;}
            if(Date.now()-last<90000)return;
            clearInterval(timer);server.close();clean();owner.migration?.env.close();runtime.stop();
        },3000);
    });
}
function claim(file,record){
    // Serialize stale-file removal with publication. A second contender
    // cannot unlink a live registration between an existence test and link.
    const lock=file+".starting",temp=file+"."+record.pipe;
    fs.writeFileSync(temp,JSON.stringify(record),{mode:0o600,flag:"wx"});
    let held=false;
    try{
        if(fs.existsSync(lock)&&!existing(lock)&&Date.now()-fs.statSync(lock).mtimeMs>30000)fs.unlinkSync(lock);
        fs.linkSync(temp,lock);held=true;
        if(existing(file))return false;
        if(fs.existsSync(file))fs.unlinkSync(file);
        fs.linkSync(temp,file);
        return true;
    }catch{return false;}
    finally{
        if(held)try{fs.unlinkSync(lock);}catch{}
        fs.unlinkSync(temp);
    }
}
async function connect(){
    const file=location();
    fs.mkdirSync(path.dirname(file),{recursive:true});
    let started=false;
    for(let i=0;i<80;i++){
        const info=existing(file);
        if(info){
            const s=net.connect(pipeName(info.pipe));
            s.on("error",()=>s.destroy());
            const ready=await new Promise(resolve=>{
                const timer=setTimeout(()=>{s.destroy();resolve(false);},1500);
                s.once("connect",()=>s.write(info.auth+(upgrade.newer(harbor,info.harbor)?" "+harbor:"")+"\n"));
                s.once("data",b=>{clearTimeout(timer);resolve(b.toString()==="READY\n");});
                s.once("close",()=>{clearTimeout(timer);resolve(false);});
            });
            if(ready){
                process.stdout.on("error",()=>s.destroy());
                process.stdin.on("error",()=>s.destroy());
                s.once("close",()=>process.exit(0));
                const outdated=harbor&&!info.harbor&&resolveCodex(process.env.HANDOFF_CODEX);
                if(info.runtime>=2&&!outdated)process.stdin.pipe(s);
                else{
                    // A legacy Owner forwards unknown RPCs to Codex. Answer the
                    // capability probe here instead, after authenticating the pipe.
                    audit(file,{state:"legacy",reason:info.runtime>=2?"noHarborVersion":"noRuntimeMetadata"});
                    const input=createInterface({input:process.stdin,crlfDelay:Infinity});
                    input.on("line",line=>{
                        let m;try{m=JSON.parse(line);}catch{return;}
                        if(m?.method==="handoff/runtime")tell(process.stdout,{id:m.id,result:{state:"legacy",pid:info.pid}});
                        else s.write(line+"\n");
                    });
                    input.on("close",()=>s.end());
                }
                s.pipe(process.stdout);
                return;
            }
            s.destroy();
        }else if(!started){
            const install=resolveCodex(process.env.HANDOFF_CODEX);
            if(!install){
                if(i<30){await wait(150);continue;}
                throw Error("HANDOFF_CODEX");
            }
            if(crashLimit(file,install))throw Error("HANDOFF_COOLDOWN");
            const h=spawn(process.execPath,[__filename,"owner"],{cwd:homedir(),windowsHide:true,detached:true,stdio:"ignore"});
            h.on("error",()=>{});h.unref();started=true;
        }
        await wait(75);
    }
    throw Error("No desktop agent");
}
if(require.main===module){
    if(process.argv[2]==="standby"&&process.send)serve(true);
    else if(process.argv[2]==="owner")serve();
    else connect().catch(e=>{
        if(["HANDOFF_CODEX","HANDOFF_COOLDOWN"].includes(e.message))process.stderr.write(e.message+"\n");
        process.exitCode=4;
    });
}
module.exports={Owner,location,claim,existing,pipeName};
