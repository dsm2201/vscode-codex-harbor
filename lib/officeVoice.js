"use strict";
// A phone conversation with the coordinator must not borrow a specialist's
// live thread. The isolated voice model may request an Advisor answer. It
// cannot attach a chat, dispatch work, approve requests or write to a sheet.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID}=require("node:crypto");
const {cliPath}=require("./codexInstall");
const {Engine}=require("./deskRuntime");
const {environment,restrictions}=require("./advisorRunner");
const {confirmAccount}=require("./deskProfile");
const {preference}=require("./specialistCard");
const {endCommand}=require("./callLog");
const {CallGraph}=require("./callGraph");
const prefix="thread/realtime/";
const prompt=[
    "Ты Harbor, голосовой оркестратор. Говори по-русски кратко и естественно. Поздороваться и ответить на бытовую реплику можешь сам.",
    "Вопрос о проектах, устройствах, знаниях, прошлых решениях, специалистах или просьбу что-то сделать обязательно передай в Codex. Дождись ответа Harbor и озвучь основное.",
    "Доступно обсуждение и подготовка поручений. Для отправки нужно явное подтверждение на экране. Не утверждай, что что-то запущено, без подтверждения. Финансовые записи только на вкладке Финансы.",
    "Во время работы можно отвечать на уточнения. Завершение звонка обрабатывает приложение."
].join("\n");
const rules="Harbor самостоятельно готовит ответы через клиент. Ничего не выполняй. Кратко подтверди получение без ответа по существу.";
const homeOf=profile=>profile?.home||process.env.CODEX_HOME||path.join(os.homedir(),".codex");
// App-server merges TOML tables. An empty table does not disable previously
// configured servers. Override simple declarations for this process only,
// then require the effective configuration to contain no enabled server.
function serverFlags(home){
    const file=path.join(home,"config.toml");
    const stat=fs.statSync(file,{throwIfNoEntry:false});
    if(!stat)return [];
    if(!stat.isFile()||stat.size>1024*1024)throw Error("config");
    const names=new Set();
    for(const m of fs.readFileSync(file,"utf8").matchAll(/^\s*\[\s*mcp_servers\s*\.\s*["']?([\w-]+)["']?\s*[.\]]/gm))
        names.add(m[1]);
    return [...names].flatMap(name=>["-c","mcp_servers."+name+".enabled=false"]);
}
function launch({profile,dir,receive,exit}){
    const exe=cliPath();
    if(!exe)throw Error("unavailable");
    const home=homeOf(profile);
    if(!path.isAbsolute(home))throw Error("home");
    const args=["app-server","--stdio",...restrictions(),"-c",'web_search="disabled"',"-c","include_environment_context=false",
        "-c","include_apps_instructions=false",...serverFlags(home)];
    return new Engine({exe},args,environment(home),(_,m)=>receive(m),exit,dir);
}
class OfficeVoice{
    constructor(office,client,valid,create=launch){
        this.office=office;
        this.client=client;
        this.valid=valid;
        this.create=create;
        this.seen=new Set();
        this.closed=false;
        this.check=()=>!this.closed&&this.valid();
    }
    guard(){
        this.office.guard(this.check);
    }
    async start(p){
        if(this.opening||!this.client||typeof p.sdp!=="string"||p.sdp.length>65536||
           !/^v=0\r?\n/.test(p.sdp)||!/^m=audio /m.test(p.sdp)||!/^m=application /m.test(p.sdp))throw Error("offer");
        this.opening=true;
        const office=this.office;
        try{
            this.guard();
            const role=p.role||undefined,job=p.job||undefined,knowledge=p.knowledge===true;
            if(role&&!office.storage.roles().some(r=>r.key===role))throw Error("role");
            if(job){
                const row=office.storage.get(job);
                if(!row?.answer||row.state!=="done"||row.expense||role&&role!==row.role)throw Error("job");
            }
            this.options={choice:preference(p.choice)||{auto:"balanced"},role,job,knowledge};
            this.map=new CallGraph(office,{role,knowledge});
            const local=[...office.desk.hosts.values()].find(h=>h.spec.local)?.spec;
            const profile=local?.profile?.();
            if(!local||local.profile&&!profile)throw Error("profile");
            const dir=this.dir=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-call-"));
            const engine=this.engine=this.create({profile,dir,receive:m=>this.event(m),exit:()=>this.stop()});
            const deadline=Date.now()+28500;
            const rpc=async(method,params,limit)=>{
                this.guard();
                const data=await engine.call(method,params,deadline,limit);
                this.guard();
                return data;
            };
            await rpc("initialize",{clientInfo:{name:"handoff_desk",title:"Codex Harbor",version:"1.0.0"},
                capabilities:{experimentalApi:true}});
            engine.send({method:"initialized"});
            const {account}=await rpc("account/read",{refreshToken:false});
            confirmAccount(profile||{},account);
            const {config}=await rpc("config/read",{includeLayers:false});
            if(!config||Object.values(config.mcp_servers||{}).some(s=>s.enabled!==false))throw Error("servers");
            // Realtime cannot start with isolatedDynamicTools. Use a standard
            // ephemeral thread with no turn environments or workspace roots.
            const started=await rpc("thread/start",{
                cwd:dir,ephemeral:true,approvalPolicy:"untrusted",sandbox:"read-only",environments:[],
                runtimeWorkspaceRoots:[],selectedCapabilityRoots:[],
                baseInstructions:rules,developerInstructions:rules,config:{web_search:"disabled",project_doc_max_bytes:0}
            },9000);
            const thread=started.thread;
            const permitted=new Set(["AGENTS.md","AGENTS.override.md"].map(file=>path.join(homeOf(profile),file).toLowerCase()));
            if(!thread?.id||thread.ephemeral!==true||thread.path||thread.cwd!==dir||started.runtimeWorkspaceRoots?.length!==0||
               started.approvalPolicy!=="untrusted"||started.sandbox?.type!=="readOnly"||started.sandbox.networkAccess!==false||
               !Array.isArray(started.instructionSources)||started.instructionSources.some(f=>!permitted.has(path.normalize(f).toLowerCase())))
                throw Error("isolation");
            const threadId=this.id=thread.id;
            const ready=new Promise(resolve=>{this.finishHandshake=resolve;});
            this.timer=setTimeout(()=>this.stop(),Math.max(1,deadline-Date.now())).unref();
            await rpc(prefix+"start",{threadId,version:"v3",outputModality:"audio",includeStartupContext:false,
                flushTranscriptTailOnSessionEnd:false,clientManagedHandoffs:true,prompt,realtimeStartInstructions:rules,
                transport:{type:"webrtc",sdp:p.sdp}},21000);
            this.accepted=true;
            this.negotiated();
            const sdp=await ready;
            this.guard();
            if(!sdp)throw Error("connection");
            clearTimeout(this.timer);
            this.logId=office.storage.markCall(this.client).id;
            this.live=true;
            return {sdp};
        }catch(e){this.stop();throw e;}
    }
    negotiated(){
        if(!this.accepted||!this.started||!this.sdp||!this.finishHandshake)return;
        this.finishHandshake(this.sdp);
        this.finishHandshake=null;
        this.sdp=null;
    }
    event(m){
        if(this.closed)return;
        const {id,method,params:p={}}=m;
        if(id!=null){
            this.engine.send({id,error:{code:-32601,message:"Not available in a Harbor call"}});
            return;
        }
        if(!this.id||p.threadId!==this.id)return;
        if(method==="thread/closed"||method===prefix+"closed"||method===prefix+"error")return this.stop();
        if(method===prefix+"started"){
            if(p.version!=="v3")return this.stop();
            this.started=true;
        }
        if(method===prefix+"sdp"&&this.finishHandshake&&typeof p.sdp==="string"&&p.sdp.length<=65536)this.sdp=p.sdp;
        this.negotiated();
        if(!this.live)return;
        if(method===prefix+"transcript/done"&&["user","assistant"].includes(p.role)&&typeof p.text==="string"){
            if(p.role==="user"&&endCommand(p.text))return this.stop();
            this.last=p.role;
            this[p.role]=p.text.trim().slice(-420);
            if(p.role==="user"&&!this.asking)this.query=this.user;
        }
        // Only a v3 server handoff is a request. Never send text deltas,
        // concatenated history, the client's data channel or a transcript tail.
        if(method===prefix+"itemAdded"&&p.item?.type==="handoff_request"){
            try{this.guard();this.handoff(p.item);}catch{this.stop();}
        }
    }
    handoff(item){
        const {handoff_id:id,item_id:key,input_transcript:input}=item;
        const ids=[id,key].filter(x=>typeof x==="string"&&x.length>0&&x.length<=256);
        if(!ids.length||ids.some(x=>this.seen.has(x))||typeof input!=="string"||!input.trim())return;
        if(this.seen.size>=512)return this.stop();
        for(const x of ids)this.seen.add(x);
        const text=input.trim();
        if(endCommand(text))return;
        const words=text.toLowerCase().replace(/[.,!…?]+/g," ").trim().replace(/\s+/g," ").replace(/^(?:хара?бор|harbou?r) /,"");
        if(/^(?:алло|привет|ты тут|слышно|ты меня слышишь|здравствуй|спасибо|пока)$/.test(words))return;
        if(this.asking){
            if(/^(?:стоп|останови ответ|отмени ответ)$/.test(words))this.office.advisor.stop(this.asking);
            else this.say("Ещё готовлю ответ. Новое поручение не отправлено.");
            return;
        }
        if(/^(?:отправить|отправь|проверить поручение|подтверждаю)$/.test(words)){
            this.say("Проверьте поручение на экране. Ничего не отправлено.");
            return;
        }
        void this.answer(text);
    }
    say(text){
        if(!this.live)return;
        try{this.guard();}catch{return this.stop();}
        // Appending speech does not turn the answer into a second user prompt.
        // On an uncertain result show the saved text. Never play it twice.
        void this.engine.call(prefix+"appendSpeech",{threadId:this.id,text},Date.now()+4500).catch(()=>{
            if(this.live)this.silent=true;
        });
    }
    async answer(text){
        const nonce=randomUUID();
        try{
            const advisor=this.office.advisor;
            advisor.ask({...this.options,nonce,text},this.client,this.check,graph=>{
                if(this.asking===nonce&&this.live){
                    this.searched=true;
                    if(this.showMap&&graph)this.map.project(text,this.check,graph);
                }
            });
            this.asking=nonce;
            this.looking=Date.now();
            this.query=text;
            this.review=null;
            this.silent=this.searched=false;
            await advisor.pending;
            this.guard();
            const row=advisor.read().rows.find(x=>x.id===nonce);
            if(row?.state!=="done")return this.say("Ответ остановлен или недоступен. Проверьте диалог Harbor.");
            const proposals=row.proposals;
            if(proposals.length){
                this.review=nonce;
                this.offers??=new Set();
                for(const tip of proposals)this.offers.add(tip.id);
            }
            const spoken=row.answer.length>850?row.answer.slice(0,800)+"… Полный ответ есть в диалоге.":row.answer;
            this.say(spoken+(proposals.length?" Проверьте поручение на экране. Ничего не отправлено.":""));
        }catch{
            this.say("Не удалось получить ответ Harbor. Поручений не отправлено. Проверьте диалог.");
        }finally{if(this.asking===nonce)this.asking=null;}
    }
    updates(){
        if(!this.offers?.size)return;
        for(const id of this.offers){
            const job=this.office.storage.get(id);
            if(!job)continue;
            if(job.client!==this.client){this.offers.delete(id);continue;}
            if(!["done","failed","unknown","question"].includes(job.state))continue;
            this.offers.delete(id);
            // Once, only after an explicit on-screen dispatch on this device.
            // No retries or instructions from a specialist's output.
            const text=job.state==="done"?"Специалист завершил работу. Ответ в поручениях.":
                job.state==="question"?"Специалисту нужно решение. Откройте поручения.":"Проверьте статус в поручениях.";
            this.say(text);
        }
    }
    pulse(map){
        if(this.closed)return {ended:true};
        this.guard();
        this.updates();
        const active=!!this.asking;
        this.showMap=map;
        const looking=this.options.knowledge&&(!this.searched||Date.now()-this.looking<2200);
        const activity=active?(looking?"knowledge":"advice"):undefined;
        return {live:true,user:this.user,assistant:this.assistant,last:this.last,activity,working:active,silent:this.silent,
            review:this.review,graph:map?this.map.project(this.query,this.check):undefined};
    }
    stop(){
        if(this.closed)return;
        this.closed=true;
        this.live=false;
        clearTimeout(this.timer);
        this.finishHandshake?.(null);
        this.finishHandshake=null;
        if(this.asking)try{this.office.advisor.stop(this.asking);}catch{}
        if(this.logId)try{this.office.storage.markCall(this.client,this.logId);}catch{}
        if(this.engine){
            if(this.id&&!this.engine.dead)this.engine.send({id:"voice:stop",method:prefix+"stop",params:{threadId:this.id}});
            this.engine.stop();
        }
        const dir=this.dir;
        if(dir){
            const clean=()=>{try{fs.rmdirSync(dir);}catch{}}; // Empty and created by this call only.
            if(this.engine?.child&&!this.engine.dead)this.engine.child.once("exit",clean);
            else clean();
        }
        this.seen.clear();
        this.map=this.sdp=this.query=this.user=this.assistant=null;
    }
}
module.exports={OfficeVoice};
