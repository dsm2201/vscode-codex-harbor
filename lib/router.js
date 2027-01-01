"use strict";

const {createInterface,stringify}=require("./rpcLines");
const {localProcess,localDeskProcess,remoteProcess,desktopError}=require("./transport");
const {activity,shouldAccept,sameFolder}=require("./deskActivity");
const {status,publish,getChoice,prepareTurn,isDeskHost,desktopTurn}=require("./deskStatus");
const {hostKey}=require("./panelRoutes");
const {RemoteImages}=require("./remoteImages");
const {runtimeReport}=require("./diagnose");
const {idleThreads}=require("./deskRuntime");
const configuration=require("./config.json");
const {panelHost,catalogRoutes}=require("./panelRoutes").reader(__dirname,configuration.remotes);
const activeThreads = new Map();
const threadDirectories = new Map();
const {Requests,publisher,threadOf}=require("./deskActions");
const approvals = new Requests(publisher(__dirname));
const pages=new Map();
let shuttingDown=false;
const hosts = [];
let sequence = 0;
let initialize;
const emit = message => process.stdout.write(stringify(message) + "\n");
const subscribed=new Map(), retries=new Map(), sent=new Map();
const inDesk=()=>process.env.HANDOFF_PREVIEW!=="1"&&isDeskHost(__dirname);
const owner=h=>h.hostId;
const recovering=new WeakSet(),legacyReaders=new WeakMap();
const attaching=new Set();
const live=activity(__dirname,(key,action)=>{
    const sub=subscribed.get(key);
    if(!sub)return;
    if(action!=="continue")return recover(key,true);
    const target=hosts[sub.index];
    if(!target||target.dead||!inDesk()||panelHost(key)!==sub.index||owner(target)!==sub.host)return;
    void target.request("handoff/continue",{threadId:key},7000).then(r=>{if(r.error)throw Error();})
        .catch(()=>transferState(sub,key,"failed"));
});
function transferState(sub,key,state,next){
    if(subscribed.get(key)===sub)live.event(sub.host,key,{method:"handoff/progress",params:{threadId:key,state,next}});
}
function targetOfMove(input){
    try{
        const {moveTarget}=require("./deskActivity");
        if(!moveTarget(input,[]))return;
        const file=require("node:path").resolve(__dirname,"../../environment.json");
        const local=require("./model").load(file,{})?.self?.name||require("node:os").hostname();
        return moveTarget(input,[{id:"local",name:local},...configuration.remotes.filter(r=>r.enabled!==false)
            .map(r=>({name:r.name,id:hostKey(r)}))]);
    }catch{return "unknown";}
}
function watch(target,key,file){
    const sub=subscribed.get(key);
    if(!sub||!target.child.durable||!inDesk()||target!==hosts[sub.index])return;
    const path=require("node:path"),pid=process.env.CODEX_ACCOUNT_PROFILES_HOST_PID;
    let threshold;
    try{threshold=require("./model").load(path.resolve(__dirname,"../../desk-hosts",pid+".json"),{}).threshold??80;}
    catch{return;}
    // Older owners understand only threshold. Keep their early transfer disabled
    // while machines are being upgraded individually.
    const before=live.rows.get(key)?.compaction;
    void target.request("handoff/watch",{threadId:key,threshold:0,compactAt:threshold,history:!!threshold},6000).then(r=>{
        if(!r.result?.ok)transferState(sub,key,"unavailable");
        else if(subscribed.get(key)===sub&&hosts[sub.index]===target){
            const unchanged=live.rows.get(key)?.compaction===before;
            live.event(sub.host,key,{method:"handoff/lastUsage",params:{contextPercent:r.result.contextPercent,
                compaction:unchanged?r.result.compaction:undefined,legacy:unchanged&&!!threshold&&!r.result.compaction}});
            // Older services cannot read history. A local router may restore
            // the display from its own open result, never from a remote path.
            if(file&&threshold&&!r.result.history&&sub.index===0&&target===local){
                const row=live.rows.get(key);
                const refresh=()=>require("./sessionUsage").readUsage(file,key,target.profile?.home).then(snapshot=>{
                    if(snapshot&&row&&live.rows.get(key)===row&&hosts[0]===target&&subscribed.get(key)?.host===sub.host)
                        live.event(sub.host,key,{method:"handoff/history",params:{baseline:r.result.compaction?.count||0,...snapshot}});
                });
                if(row&&row.legacy)legacyReaders.set(row,refresh);
                void refresh();
            }
        }
    }).catch(()=>transferState(sub,key,"unavailable"));
}
async function progress(target,key,p){
    const sub=subscribed.get(key);
    if(!sub||!inDesk()||target!==hosts[sub.index]||owner(target)!==sub.host)return;
    if(p.state==="context")return live.event(sub.host,key,{method:"handoff/context",params:p});
    if(p.state==="history")return live.event(sub.host,key,{method:"handoff/history",params:p});
    if(!["ready","linked","moving","failed","waiting","storage","saved","uncertain"].includes(p.state))return;
    if(p.state!=="ready"&&p.state!=="linked")return transferState(sub,key,p.state);
    try{
        const id=p.next;
        if(!require("./continuity").valid(id)||key===id||sub.turn||panelHost(key)!==sub.index)throw Error();
        const r=await target.request("thread/read",{threadId:id,includeTurns:false},10000);
        const t=r.result?.thread;
        if(t?.id!==id||!sameFolder(t.cwd,sub.cwd)||target.dead||subscribed.get(key)!==sub||
            sub.turn||target!==hosts[sub.index]||panelHost(key)!==sub.index)throw Error();
        require("./panelRoutes").remember(__dirname,[{id,host:sub.host}]);
        const choice=getChoice(__dirname,sub.host,key);
        if(choice)require("./deskStatus").setChoice(__dirname,sub.host,id,choice);
        if(sub.index)activeThreads.set(id,target);
        threadDirectories.set(id,t.cwd);
        transferState(sub,key,p.state,id);
    }catch{transferState(sub,key,"uncertain");}
}

// Only change the size of an explicitly paginated, newest-first page.
// The provider supplies the cursor, so older turns and full item detail survive.
function historyParams(method,params){
    const page=method==="thread/resume"?params?.initialTurnsPage:method==="thread/turns/list"?params:null;
    if(!page||page.cursor!=null||page.itemsView!=="full"||page.sortDirection!=="desc"||
        !Number.isSafeInteger(page.limit)||page.limit<=1)return params;
    const first={...page,limit:1};
    return method==="thread/resume"?{...params,initialTurnsPage:first}:first;
}
const historyPage=method=>method==="thread/turns/list"||method==="thread/items/list";

function detach(key,backend){
    for(const job of attaching)if(job.key===key)job.closed=true;
    clearTimeout(retries.get(key));retries.delete(key);
    subscribed.delete(key);sent.delete(key);
    live.forget(key);
    if(backend)approvals.clear(backend,key,undefined,true);
}

function schedule(key,attempt=0){
    if(shuttingDown||retries.has(key)||!subscribed.has(key))return;
    const backend=hosts[subscribed.get(key).index];
    const delay=backend?.replaced&&!attempt?250:Math.min(30000,8300*2**attempt);
    const timer=setTimeout(()=>recover(key,false,attempt),Math.max((backend?.drainUntil||0)-Date.now(),delay));
    timer.unref();retries.set(key,timer);
}
async function recover(key,force=false,attempt=0){
    clearTimeout(retries.get(key));retries.delete(key);
    const previous=subscribed.get(key);
    if(shuttingDown||!previous||!inDesk()||recovering.has(previous))return;
    recovering.add(previous);
    const {index,cwd,host}=previous;
    const current=()=>!shuttingDown&&previous===subscribed.get(key);
    live.note(host,key,"retry");
    try{
        if(panelHost(key)!==index)throw Error("Чат перемещён.");
        if(force&&hosts[index]?.dead)hosts[index].failedAt=0;
        if(!index&&local.dead&&local.child.durable){
            const old=local;
            replaceLocal(createLocal(old.profile));
            local.chats=new Map(old.chats);
        }
        const target=index?connect(index):local;
        await initializedHost(target);
        if(!current())return;
        if(!target.child.durable||owner(target)!==host)throw target.offline();
        const check=await target.request("thread/read",{threadId:key,includeTurns:false},12000);
        const t=check.result?.thread;
        if(!current())return;
        if(!t||t.id!==key||!sameFolder(t.cwd,cwd)||panelHost(key)!==index)throw Error("Проверьте чат.");
        if(index)activeThreads.set(key,target);
        const turn=previous.turn;
        const r=await target.request("handoff/attach",{threadId:key,cwd,restore:t.status?.type==="notLoaded"},23000);
        if(!current()||previous.turn!==turn)return;
        if(target.dead||hosts[index]!==target||panelHost(key)!==index)throw target.offline();
        if(r.result?.protocol!==1)throw Error("Обновите Desk.");
        const {active,finished}=r.result;
        if(!active&&t.status?.type==="notLoaded"&&!r.result.restored){
            // Legacy owners only subscribe the socket. Never re-send a resume
            // with an unknown outcome to the same backend.
            await restoreThread(target,key,cwd);
            if(!current()||previous.turn!==turn)return;
            if(target.dead||hosts[index]!==target||panelHost(key)!==index)throw target.offline();
        }
        if(active){
            previous.turn=active;live.note(host,key,"working",active);
        }else if(turn&&previous.turn===turn){
            // Read only. Never replay a turn, command or approval on reconnect.
            // Most completed turns are the latest one. Avoid transporting the
            // entire conversation on every lost connection. Older servers and
            // older turns still use the validated read below.
            const page=await target.request("thread/turns/list",{threadId:key,limit:1,itemsView:"full",sortDirection:"desc"},120000);
            if(!current()||previous.turn!==turn)return;
            let done=page.result?.data?.find(x=>x.id===turn);
            if(!done){
                const full=await target.request("thread/read",{threadId:key,includeTurns:true},120000);
                if(!current()||previous.turn!==turn)return;
                if(full.result?.thread?.id!==key||!sameFolder(full.result.thread.cwd,cwd))throw Error("Проверьте чат.");
                done=full.result.thread.turns?.find(x=>x.id===turn);
            }
            if(done&&["failed","completed","interrupted"].includes(done.status)&&previous.turn===turn){
                for(const item of done.items||[])if(item.type==="agentMessage")
                    target.receive({method:"item/completed",params:{threadId:key,turnId:turn,item}});
                target.receive({method:"turn/completed",params:{threadId:key,turn:done}});
            }else if(previous.turn===turn)live.note(host,key,finished===turn?"done":"failed");
        }else if(!previous.turn)live.note(host,key,"ready");
        watch(target,key);
        void target.observe(true).catch(()=>{});
    }catch{
        if(current()){
            live.note(host,key,"offline");
            schedule(key,attempt+1);
        }
    }finally{recovering.delete(previous);}
}

class Backend {
    constructor(name, child, peer) {
        this.name = name;
        this.peer=peer;
        this.hostId=peer?hostKey(peer):"local";
        this.child = child;
        this.pending = new Map();
        if(peer)this.images=new RemoteImages(__dirname,this.hostId,this.request.bind(this));
        this.dead = false;
        this.ready = null;
        const broken=()=>{if(!this.dead){this.close();child.kill();}};
        createInterface({ input: child.stdout }).on("error",broken).on("line", line => {
            try { this.receive(JSON.parse(line)); }
            catch (error) { process.stderr.write(this.name + ": invalid RPC message\n"); }
        });
        child.stdin.on("error",broken);
        child.stderr.on("error",broken);
        child.stderr.on("data",b=>{this.detail=desktopError?.(b.toString())||this.detail;});
        child.once("error", () => this.close());
        child.once("exit", () => this.close());
    }

    offline(){
        return new Error(this.name+" · "+(desktopError?.(this.child.desktopIssue)||this.detail||"нет соединения"));
    }

    observe(force=false) {
        if(this.dead)return Promise.reject(this.offline());
        if(this.observation)return this.observation;
        if(!force&&this.info?.at>Date.now()-45000)return Promise.resolve(this.info);
        const call=async(method,params)=>{
            const m=await this.request(method,params,5000);
            if(m.error)throw Error(method);
            return m.result;
        };
        this.observation=status(call,this.child.desktopSession).then(info=>{
            if(this.dead)throw this.offline();
            this.info=info;
            try{publish(__dirname,this.peer,info);}catch{}
            return info;
        }).finally(()=>{this.observation=null;});
        return this.observation;
    }

    close() {
        if (this.dead) return;
        this.dead = true;
        clearTimeout(this.catalogTimer);
        clearTimeout(this.runtimeTimer);
        clearTimeout(this.updateTimer);
        this.failedAt=this.replaced?0:Date.now();
        this.images?.close();
        if(!shuttingDown)for(const [requestId,r] of approvals.pending){
            if(r.backend===this&&r.kind&&r.thread)
                emit({method:"serverRequest/resolved",params:{threadId:r.thread,requestId}});
        }
        approvals.clear(this);
        if(!shuttingDown&&hosts.includes(this))for(const [key,r] of subscribed)if(r.host===owner(this)){
            live.note(r.host,key,"offline");
            if(this.child.durable)schedule(key);
        }
        for (const { reject } of this.pending.values()) reject(this.offline());
        this.pending.clear();
    }

    send(message) {
        if (this.dead) throw this.offline();
        this.child.stdin.write(stringify(message) + "\n");
    }

    request(method, params, timeout = 30000, pageJob) {
        const id = "handoff:" + ++sequence;
        return new Promise((resolve, reject) => {
            if (this.dead) return reject(this.offline());
            let rescue;
            const timer = setTimeout(() => {
                clearTimeout(rescue);
                this.pending.delete(id);
                reject(new Error(this.name + " timed out"));
            }, timeout);
            this.pending.set(id, {
                resolve: reply => { clearTimeout(rescue);clearTimeout(timer);resolve(reply); },
                reject: error => { clearTimeout(rescue);clearTimeout(timer);reject(error); },
            });
            if(pageJob&&historyPage(method)&&this===local&&this.child.recoverPage){
                const key=params.threadId;
                const current=()=>!pageJob.closed&&!shuttingDown&&!this.dead&&this===local&&
                    this.pending.has(id)&&!activeThreads.has(key)&&!panelHost(key);
                rescue=setTimeout(async()=>{
                    if(!current())return;
                    const live=async()=> (await this.request("thread/read",{threadId:key,includeTurns:false},4000)).result?.thread;
                    try{
                        const result=await this.child.recoverPage({method,params,current,live});
                        if(result&&current())this.receive({id,result});
                    }catch{/* The original request keeps its deadline. */}
                },2500);
            }
            try { this.send({ id, method, params }); }
            catch (error) {
                this.pending.delete(id);
                clearTimeout(rescue);
                clearTimeout(timer);
                reject(error);
            }
        });
    }

    receive(message) {
        if(this.dead)return;
        if(message.method==="handoff/runtime"&&message.id===undefined){
            this.runtime=message.params;
            if(this.runtime?.upgrade?.state==="replaced")this.replaced=true;
            runtimeReport(__dirname,this.hostId,this.runtime);
            return;
        }
        if (!message.method) {
            const pending = this.pending.get(message.id);
            if (pending) {
                this.pending.delete(message.id);
                pending.resolve(message);
            }
            return;
        }
        if(["turn/completed","account/updated"].includes(message.method)){
            clearTimeout(this.updateTimer);
            this.updateTimer=setTimeout(()=>this.observe(true).catch(()=>{}),800);
            this.updateTimer.unref();
        }
        if(message.method==="serverRequest/resolved"){
            const resolved=approvals.resolved(this,message.params||{});
            if(!resolved)return;
            message.params=resolved;
        }
        const threadId = threadOf(message.params);
        if(message.method==="handoff/project"){
            const cwd=message.params?.cwd,sub=subscribed.get(threadId);
            if(!this.child.durable||typeof cwd!=="string"||!cwd||
                (this!==hosts[0]&&activeThreads.get(threadId)!==this))return;
            threadDirectories.set(threadId,cwd);
            if(this.chats?.has(threadId)){this.chats.set(threadId,cwd);this.generation++;}
            if(sub&&sub.host===owner(this))sub.cwd=cwd;
            return;
        }
        if(message.method==="handoff/progress"){void progress(this,threadId,message.params);return;}
        if (this !== hosts[0] && (!threadId || activeThreads.get(threadId) !== this)) return;
        const key=owner(this),p=message.params,sub=subscribed.get(threadId);
        if(sub&&sub.host===key){
            if(message.method==="turn/started")sub.turn=p.turn?.id;
            if(message.method==="turn/completed"){
                if(!sub.turn||sub.turn===p.turn?.id)sub.turn=null;
                sent.delete(threadId);
            }
            live.event(key,threadId,message);
            if(message.method==="item/completed"&&p.item?.type==="contextCompaction"){
                const row=live.rows.get(threadId),refresh=legacyReaders.get(row);
                if(refresh&&row.legacy)setTimeout(()=>{if(live.rows.get(threadId)===row)void refresh();},500).unref();
            }
            if(message.id!==undefined&&p?.turnId&&sub.turn===p.turnId&&sent.get(threadId)===p.turnId&&
                shouldAccept(__dirname,key,sub.cwd,message)&&inDesk()){
                this.send({id:message.id,result:{decision:"accept"}});
                live.note(key,threadId,null,p.turnId,false,true);
                return;
            }
        }
        if(profiles&&this===local&&threadId){
            if(message.method==="turn/started")this.turns.add(threadId);
            if(["turn/completed","thread/closed","thread/archived"].includes(message.method))this.turns.delete(threadId);
            if(["thread/closed","thread/archived"].includes(message.method)&&this.chats.delete(threadId))this.generation++;
        }
        if(threadId&&message.method==="thread/status/changed")approvals.status(this,threadId,message.params.status);
        if(threadId&&["turn/completed","thread/closed","thread/archived"].includes(message.method))
            approvals.clear(this,threadId,message.params.turn?.id??message.params.turnId);
        if (message.id !== undefined) {
            const id = "handoff-approval:" + ++sequence;
            approvals.add(this,id,message);
            message.id = id;
        }
        if(this.images&&threadId&&message.id===undefined&&!["serverRequest/resolved","thread/status/changed","error"].includes(message.method))this.images.forward(threadId,threadDirectories.get(threadId),message,emit);
        else emit(message);
    }
}

const {readWindowProfile,waitForProfile,confirmAccount,profileChanges,sameProfile,unavailable}=require("./deskProfile");
const deskMode=!!localDeskProcess&&inDesk();
const managed=deskMode&&configuration.mode==="switcher";
const windowProfile=()=>readWindowProfile(require("./transport").switchRoot);
function createLocal(profile){
    const child=deskMode?localDeskProcess(configuration,profile?.home):localProcess(configuration,process.argv.slice(2));
    return Object.assign(new Backend("Локально",child),{profile,generation:0,chats:new Map(),turns:new Set()});
}
let local,profiles,bootError,profileTimer;
function replaceLocal(next){hosts[0]=local=next;}
function retire(backend){
    backend.close();
    backend.child.stdin.end();
    setTimeout(()=>backend.child.kill(),1000).unref();
}
function idle(backend){
    return !shuttingDown&&!backend.dead&&backend.ready&&!backend.pending.size&&!backend.turns.size&&
        ![...approvals.pending.values()].some(p=>p.backend===backend)&&
        ![...subscribed.values()].some(s=>!s.index&&s.turn)&&
        ![...attaching].some(t=>t.local===backend);
}
async function prepareLocal(old,next){
    const snapshot=[...old.chats];
    const generation=old.generation;
    await initializedHost(next);
    const reply=await next.request("account/read",{refreshToken:false},6000);
    confirmAccount(next.profile,reply.result?.account);
    for(const [threadId,cwd] of snapshot){
        // Reattach by ID to the same local history. A resume is metadata-only.
        const result=await next.request("thread/resume",{threadId,excludeTurns:true},15000);
        const t=result.result?.thread;
        if(!t||t.id!==threadId||!sameFolder(t.cwd,cwd)||t.status?.type==="active")
            throw Error("Не удалось подтвердить локальный чат при смене аккаунта.");
        next.chats.set(threadId,cwd);
    }
    if(old.generation!==generation)throw Error("Состав локальных чатов изменился.");
}
function checkProfile(){
    if(!profiles||!idle(local))return;
    try{profiles.sync(true)?.catch(()=>{});}catch{}
}
async function boot(){
    const profile=managed?await waitForProfile(windowProfile):undefined;
    if(shuttingDown)return;
    replaceLocal(createLocal(profile));
    if(managed){
        profiles=profileChanges({read:windowProfile,current:()=>local,idle,open:createLocal,retire,
            prepare:prepareLocal,commit(next){replaceLocal(next);for(const key of next.chats.keys())watch(next,key);void next.observe(true).catch(()=>{});}});
        profileTimer=setInterval(checkProfile,1500);
        profileTimer.unref();
    }
}
async function verifyLocal(backend){
    const reply=await backend.request("account/read",{refreshToken:false},6000);
    confirmAccount(backend.profile,reply.result?.account);
    const chosen=windowProfile()||await waitForProfile(windowProfile,600);
    if(backend!==local||!sameProfile(backend.profile,chosen))throw Error(unavailable);
}
const starting=boot().catch(error=>{bootError=error;});
function connect(i,opening=false) {
    const old=hosts[i];
    if(old && (!old.dead || (!opening&&!old.drainUntil&&Date.now()-old.failedAt<8000))) return old;
    if(shuttingDown) throw Error("Codex Handoff закрывается");
    const p=configuration.remotes[i-1];
    const host=new Backend(p.name,remoteProcess(p,__dirname,inDesk()?"desk":""),p);
    hosts[i]=host;
    return host;
}

async function restoreThread(backend,threadId,cwd){
    backend.restoring??=new Map();
    if(!backend.restoring.has(threadId)){
        const job=backend.request("thread/resume",{threadId,excludeTurns:true},15000).then(r=>{
            const t=r.result?.thread;
            if(t?.id!==threadId||!sameFolder(t.cwd,cwd)||t.status?.type!=="idle")throw Error("Проверьте чат.");
            backend.restoring.delete(threadId);
        });
        backend.restoring.set(threadId,job);
    }
    return backend.restoring.get(threadId);
}
const drained=new Map();
async function monitorRuntime(host){
    if(host.dead||shuttingDown)return;
    try{
        if(!host.runtime){
            const r=await host.request("handoff/runtime",{},15000);
            if(!r.result?.state)return;
            host.runtime=r.result;
        }
        runtimeReport(__dirname,owner(host),host.runtime);
        // Old owners have a 90s idle TTL. Release only this proxy after
        // checking every loaded thread, pending request and approval.
        if(host.runtime.state==="legacy"){
            const key=owner(host)+"/"+host.runtime.pid;
            const clear=()=>!host.dead&&!shuttingDown&&!attaching.size&&!host.pending.size&&
                !host.turns?.size&&hosts.includes(host)&&
                ![...approvals.pending.values()].some(p=>p.backend===host)&&
                ![...subscribed.values()].some(s=>s.host===owner(host)&&s.turn);
            if(clear()&&(drained.get(key)||0)<Date.now()){
                const deadline=Date.now()+10000;
                const watched=new Set([...subscribed].filter(([,s])=>s.host===owner(host)).map(([id])=>id));
                await idleThreads(async(method,p)=>{
                    if(!clear()||Date.now()>deadline)throw Error();
                    const r=await host.request(method,p,4000);
                    if(r.error)throw Error();
                    return r.result;
                },watched);
                if(clear()){
                    drained.set(key,Date.now()+900000);
                    host.drainUntil=Date.now()+98000;
                    retire(host);
                }
            }
        }
    }catch{}
    if(!host.dead&&!shuttingDown){
        host.runtimeTimer=setTimeout(()=>monitorRuntime(host),30000);
        host.runtimeTimer.unref();
    }
}
async function initializedHost(host) {
    if (!host.ready) {
        host.ready = host.request("initialize", initialize, host.child.durable?30000:host===local?9000:19000).then(reply => {
            if (reply.error) throw new Error(host.name + ": initialization failed");
            host.send({ method: "initialized" });
            if(host.child.durable&&inDesk()){
                host.runtimeTimer=setTimeout(()=>monitorRuntime(host),20000);
                host.runtimeTimer.unref();
            }
            return reply;
        }).catch(e=>{if(host!==local) {host.close();host.child.kill();}throw e;});
    }
    return host.ready;
}

// A list request is not a subscription. Drop its own proxy once idle,
// without closing another window's owner, an approval or a live chat.
function releaseCatalog(host){
    if(!host.peer||!host.child.durable||!inDesk()||host.dead)return;
    clearTimeout(host.catalogTimer);
    const check=()=>{
        if(shuttingDown||host.dead||!hosts.includes(host))return;
        if(host.openChats?.size||[...subscribed.values()].some(s=>s.host===owner(host)))return;
        if(attaching.size||host.pending.size||host.observation||
          [...approvals.pending.values()].some(p=>p.backend===host))return releaseCatalog(host);
        host.listReleased=true;
        retire(host);
        host.failedAt=0;
    };
    host.catalogTimer=setTimeout(check,90000);
    host.catalogTimer.unref();
}
async function list(params={}) {
    if (params.archived || !configuration.remotes.length) return local.request("thread/list",params);
    const prev=params.cursor ? pages.get(params.cursor) : null;
    if(params.cursor && !prev) {
        if (String(params.cursor).startsWith("handoff:")) throw Error("Обнови список чатов.");
        return local.request("thread/list",params);
    }
    const ids=prev ? new Set(prev.ids) : new Set();
    const cursors=prev?.cursors || [null,...configuration.remotes.map(()=>null)];
    const items=await Promise.allSettled(cursors.map(async (cursor,i)=>{
        if(cursor===false)return;
        const host=i?connect(i):local;
        await initializedHost(host);
        const query={...params,cursor};
        if(inDesk())delete query.cwd;
        if(i){delete query.cwd;query.limit=Math.min(50,query.limit||50);}
        const reply=await host.request("thread/list",query,i?6500:30000).finally(()=>releaseCatalog(host));
        if(reply.error)throw Error(host.name+": не удалось прочитать список чатов");
        return {host,result:reply.result};
    }));
    if(items[0].status==="rejected") throw items[0].reason;
    if(process.env.HANDOFF_PREVIEW==="1" && items.some(x=>x.status==="rejected"))throw Error("Не все компьютеры доступны в пробном запуске.");
    const data=[],next=cursors.map(()=>false),pinned=catalogRoutes();
    for(const [i,item] of items.entries()) {
        if(item.status!=="fulfilled"||!item.value)continue;
        const {host,result}=item.value;
        next[i]=result.nextCursor||false;
        for(const row of result.data){
            if(ids.has(row.id))continue;
            const index=pinned(row.id);
            if(index!==undefined&&index!==i)continue;
            ids.add(row.id);
            if(!i){activeThreads.delete(row.id);data.push(row);continue;}
            activeThreads.set(row.id,host);
            threadDirectories.set(row.id,row.cwd);
            data.push({...row,name:(row.name||row.preview||"Чат")+" · "+host.name});
        }
    }
    const nextCursor=next.some(Boolean)?"handoff:"+ ++sequence:null;
    if(nextCursor){
        if(pages.size>=64)pages.delete(pages.keys().next().value);
        pages.set(nextCursor,{ids,cursors:next});
    }
    data.sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
    return {result:{...items[0].value?.result,data,nextCursor}};
}

// A pinned tab can open while the catalog's SSH session is going away.
// Retry only the handshake and read-only identity check, before dispatch.
async function openPinned(key,index,job,retry,expectedCwd){
    for(let n=0;;n++){
        if(job?.closed||panelHost(key)!==index)throw Error("Чат уже закрыт или перемещён.");
        const target=connect(index,!!job);
        let check;
        try{
            await initializedHost(target);
            if(job?.closed)throw Error("Вкладка уже закрыта.");
            check=await target.request("thread/read",{threadId:key,includeTurns:false});
        }catch(error){
            if(n||!retry||shuttingDown||job?.closed||!target.dead||!target.child.durable||
                target.child.desktopIssue&&target.child.desktopIssue!=="HANDOFF_DESKTOP_TIMEOUT")throw error;
            continue;
        }
        const thread=check.result?.thread;
        if(job?.closed||thread?.id!==key||!thread.cwd||panelHost(key)!==index||
            (expectedCwd&&!sameFolder(thread.cwd,expectedCwd)))throw Error("Чат недоступен на выбранном ПК.");
        activeThreads.set(key,target);
        threadDirectories.set(key,thread.cwd);
        return target;
    }
}

async function dispatch(message) {
    await starting;
    if(shuttingDown)return;
    if(bootError){
        if(message.id!==undefined)emit({id:message.id,error:{code:-32000,message:bootError.message}});
        return;
    }
    if (!message.method) {
        const route = approvals.take(message.id);
        if (route) {
            if(!route.backend.dead) route.backend.send({ ...message, id: route.originalId });
        }
        return;
    }
    const { method, id } = message;
    let params=message.params;
    let job;
    if (method === "initialized") return;
    if (method === "initialize") initialize = params;
    try {
        // Editor tabs request a summary by conversationId before the webview
        // asks to resume by threadId. Both must reach the same computer.
        const key=params?.threadId ?? (method==="getConversationSummary"?params?.conversationId:undefined);
        const closing=key&&(method==="thread/unsubscribe"||method==="thread/closed");
        if(!closing&&local?.dead&&local.child.durable&&(local.drainUntil||Date.now()-local.failedAt>=8000)&&
           !activeThreads.get(key)&&(typeof key!=="string"||!/^[a-f0-9-]{36}$/i.test(key)||!panelHost(key))){
            const old=local;
            replaceLocal(createLocal(old.profile));
            local.chats=new Map(old.chats);
            await initializedHost(local);
        }
        let backend=activeThreads.get(key);
        const reading=historyPage(method);
        if(key&&(method==="turn/start"||method==="thread/resume"||reading)){
            job={key};
            attaching.add(job);
        }
        // Retire the view before waiting for a peer. An offline peer may
        // never acknowledge an unsubscribe and must not trigger a new SSH job.
        if(closing)detach(key,backend||local);
        if(key&&typeof key==="string"&&/^[a-f0-9-]{36}$/i.test(key)){
            const pinned=panelHost(key);
            if(pinned!==undefined){
                if(backend && backend!==hosts[pinned]&&!backend.dead)throw Error("Этот чат встречается на разных ПК. Обнови выбор в Handoff.");
                if(pinned>0&&(!backend||backend.dead)){
                    if(closing){
                        if(id!==undefined)emit({id,result:{status:"unsubscribed"}});
                        return;
                    }
                    backend=await openPinned(key,pinned,job,method==="thread/resume"||reading,threadDirectories.get(key));
                }
                if(["turn/start","turn/steer","thread/queue/add","thread/queue/start"].includes(method)&&
                   subscribed.has(key)&&(retries.has(key)||recovering.has(subscribed.get(key)))){
                    const subscription=subscribed.get(key);
                    if(retries.has(key))await recover(key,true);
                    if(subscribed.get(key)!==subscription||retries.has(key)||recovering.has(subscription)||job?.closed||panelHost(key)!==pinned)
                        throw Error("Desk восстанавливает чат. Запрос не отправлен.");
                    backend=activeThreads.get(key);
                }
            }
        }
        // Unpinned catalog rows can outlive a deliberately closed list proxy.
        // Confirm both device and working directory before the first dispatch.
        if(backend?.listReleased){
            if(closing){
                if(id!==undefined)emit({id,result:{status:"unsubscribed"}});
                return;
            }
            const i=configuration.remotes.indexOf(backend.peer)+1,cwd=threadDirectories.get(key);
            if(!i||!cwd||panelHost(key)!==undefined)throw backend.offline();
            const target=connect(i,true);
            await initializedHost(target);
            const {result}=await target.request("thread/read",{threadId:key,includeTurns:false});
            const route=activeThreads.get(key);
            if(job?.closed||target.dead||hosts[i]!==target||owner(target)!==owner(backend)||
                (route!==backend&&route!==target)||panelHost(key)!==undefined||
                result?.thread?.id!==key||!sameFolder(result.thread.cwd,cwd))throw backend.offline();
            activeThreads.set(key,backend=target);
            releaseCatalog(backend);
        }
        if(backend?.peer&&key){
            if(closing){
                backend.openChats?.delete(key);
                releaseCatalog(backend);
            }else if(["thread/resume","thread/start","thread/fork","turn/start","turn/steer","thread/queue/add","thread/queue/start"].includes(method)){
                (backend.openChats??=new Set()).add(key);
            }
        }
        const startingWork=["turn/start","thread/queue/add","thread/start","thread/fork"].includes(method);
        if(profiles&&!backend){
            // Remote requests never wait for a local switch. Interrupt and
            // approval messages always go to the owner of the running turn.
            if(startingWork)await profiles.sync();
            else if(profiles.active()&&!closing&&method!=="turn/interrupt")await profiles.active().catch(()=>{});
            if(closing&&key&&local.chats.delete(key))local.generation++;
            if(job)job.local=local;
        }
        backend??=local;
        if(job?.closed)throw Error("Вкладка уже закрыта. Запрос не отправлен.");
        let reply;
        if (method === "initialize") reply = await initializedHost(local);
        else if (method === "thread/list"){
            if(inDesk()&&params?.cwd){params={...params};delete params.cwd;}
            reply=await list(params);
        }
        else if (id === undefined) { backend.send(message); return; }
        else {
            if (backend !== local && params && (method === "thread/resume" || method === "thread/fork")) {
                delete params.cwd;
            }
            if(method==="turn/start"&&params){
                if(backend!==local){
                    const cwd=threadDirectories.get(params.threadId);
                    if(!cwd)throw Error("Папка чата не подтверждена. Заново открой чат через Codex Harbor.");
                    params={...params,cwd};
                }
                if(typeof key==="string"&&/^[a-f\d-]{36}$/i.test(key)){
                    if(panelHost(key)!==undefined&&isDeskHost(__dirname))params=desktopTurn(params);
                    const choice=getChoice(__dirname,owner(backend),key);
                    if(choice||backend!==local)params=prepareTurn(params,choice,await backend.observe(!!choice?.auto),backend.name);
                }
            }
            if(job?.closed)throw Error("Вкладка уже закрыта. Запрос не отправлен.");
            if(profiles&&backend===local&&startingWork){
                await verifyLocal(backend);
                if(job?.closed||shuttingDown)throw Error("Вкладка уже закрыта. Запрос не отправлен.");
            }
            const remote=backend!==local;
            if(remote)params=historyParams(method,params);
            const timeout=remote&&(reading||method==="thread/resume"||method==="thread/read"&&params?.includeTurns)?120000:60000;
            try{
                reply=await backend.request(method,params,timeout,reading?job:undefined);
            }catch(error){
                // A failed *page read* is safe to repeat once on the same
                // pinned host. Never repeat resume, turns, approvals or tools.
                const index=remote&&reading&&key&&panelHost(key),cwd=threadDirectories.get(key);
                if(!index||!cwd||!job||job.closed||shuttingDown||!backend.dead||
                    !backend.child.durable||owner(backend)!==hostKey(configuration.remotes[index-1]))throw error;
                backend=await openPinned(key,index,job,false,cwd);
                if(job.closed)throw error;
                reply=await backend.request(method,params,timeout);
            }
            // Only project to the IDE viewer. Never send these items to Codex.
            if(reply.result?.harborCalls&&(method==="thread/resume"||method==="thread/turns/list")){
                const r=reply.result,project=require("./callLog").project;
                if(method==="thread/resume"&&r.thread)r.thread.turns=project(r.thread.turns,r.harborCalls,true,true);
                if(method==="thread/turns/list")r.data=project(r.data,r.harborCalls,!params.cursor,true);
                delete r.harborCalls;
            }
            if(profiles&&backend===local&&!job?.closed&&!reply.error){
                const t=reply.result?.thread;
                if(["thread/start","thread/resume","thread/fork"].includes(method)&&t?.id&&t.cwd){
                    backend.chats.set(t.id,t.cwd);
                    backend.generation++;
                }
                if(method==="turn/start"&&key&&reply.result?.turn?.status==="inProgress")backend.turns.add(key);
            }
            // New native tabs do not go through the Desk picker. Record the
            // actual destination only after a successful, non-ephemeral open.
            const opened=reply.result?.thread;
            if(!job?.closed&&!reply.error&&backend.child.durable&&inDesk()&&
                ["thread/start","thread/resume","thread/fork"].includes(method)&&
                !params?.ephemeral&&!opened?.ephemeral&&opened?.cwd&&require("./continuity").valid(opened.id)&&
                (method!=="thread/resume"||opened.id===key)&&panelHost(opened.id)===undefined){
                try{
                    const host=owner(backend);
                    require("./panelRoutes").remember(__dirname,[{host,id:opened.id}]);
                    threadDirectories.set(opened.id,opened.cwd);
                    if(method!=="thread/resume"){
                        subscribed.set(opened.id,{host,cwd:opened.cwd,index:hosts.indexOf(backend)});
                        watch(backend,opened.id,opened.path);
                    }
                }catch{/* Another window may already own the route. Never retry a creation. */}
            }
            if(job&&!reading&&!job.closed&&!reply.error&&backend.child.durable&&inDesk()&&panelHost(key)===hosts.indexOf(backend)){
                const host=owner(backend),thread=reply.result?.thread;
                const cwd=thread?.cwd||threadDirectories.get(key)||subscribed.get(key)?.cwd;
                const turn=reply.result?.turn?.id||thread?.turns?.findLast?.(t=>t.status==="inProgress")?.id||subscribed.get(key)?.turn;
                if(cwd){
                    subscribed.set(key,{host,cwd,index:hosts.indexOf(backend),turn});
                    if(method==="turn/start"&&turn)sent.set(key,turn);
                    live.note(host,key,turn||thread?.status?.type==="active"?"working":"ready",turn);
                    if(method==="turn/start"&&turn&&turn===reply.result?.turn?.id)
                        live.move(host,key,turn,targetOfMove(message.params.input));
                }
            }
            if(method==="thread/resume"&&!job?.closed&&!reply.error){
                approvals.status(backend,key,reply.result?.thread?.status);
                watch(backend,key,reply.result?.thread?.path);
                void backend.observe().catch(()=>{});
            }
            if (backend !== local && reply.result?.thread?.id) {
                const thread = reply.result.thread;
                activeThreads.set(thread.id, backend);
                threadDirectories.set(thread.id, thread.cwd);
                thread.name = (thread.name ?? thread.preview ?? "Чат") + " · " + backend.name;
            }
        }
        const { result, error } = reply;
        if(!error&&backend.images&&key&&method!=="thread/list"){
            const thread=result?.thread?.id||key;
            backend.images.forward(thread,threadDirectories.get(thread),{id,result},emit,method);
            return;
        }
        emit(error ? { id, error } : { id, result });
    } catch (error) {
        if (id !== undefined) emit({ id, error: { code: -32000, message: error.message } });
    } finally { if(job)attaching.delete(job); }
}

createInterface({ input: process.stdin })
    .on("line", line => {
        try { void dispatch(JSON.parse(line)); }
        catch { process.stderr.write("Invalid request\n"); }
    })
    .on("close", () => { shuttingDown=true;clearInterval(profileTimer);for(const h of hosts)if(h){h.close();h.child.stdin.end();setTimeout(()=>h.child.kill(),1000).unref();} });
