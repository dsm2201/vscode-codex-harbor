"use strict";
const path=require("node:path"),fs=require("node:fs");
const {createHash,randomUUID}=require("node:crypto");
const {sameFolder}=require("./deskActivity");
const {load,save}=require("./model");
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const uuid=x=>typeof x==="string"&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(x);
const active=new Set(["sending","queued","running","question","unknown"]);
const brief=(v,n=180)=>String(v||"").replace(/\b(?:sk-|ghp_|github_pat_|Bearer\s+|ya29\.)[^\s]+/gi,"…")
    .replace(/((?:пароль|password|token|key|секрет|secret)\s*[:=]\s*)\S+/gi,"$1…").replace(/\s+/g," ").trim().slice(0,n);
class OfficeError extends Error{}
const fail=message=>{throw new OfficeError(message);};
function normalize(s){
    return String(s||"").toLowerCase().replace(/ё/g,"е").replace(/[^\p{L}\d]+/gu," ").trim();
}
function aliases(raw){
    const labels=[...new Set(String(raw||"").split(/[,;\n]/).map(normalize).filter(Boolean))];
    if(labels.length>24||labels.some(x=>x.length>64))fail("До 24 фраз по 64 знака.");
    return labels;
}
function route(roles,text,choice){
    if(choice)return roles.filter(r=>r.key===choice);
    const message=" "+normalize(text)+" ";
    const has=x=>!!x&&message.includes(" "+normalize(x)+" ");
    const named=roles.filter(r=>has(r.name));
    if(named.length)return named;
    return roles.filter(r=>r.aliases.some(has));
}
function scopeOf(desk){
    const specs=[...desk.hosts.values()].map(h=>h.spec);
    const local=specs.find(s=>s.local),profile=local?.profile?.();
    if(!local||local.profile&&!profile)fail("Ожидаю профиль окна Harbor.");
    return digest([profile?[profile.id,profile.home,profile.email]:"direct",specs.map(s=>s.id).sort()]);
}
class Journal{
    constructor(root,scope){
        this.dir=path.join(root,"office",scope);
        this.rolesFile=path.join(this.dir,"roles.json");
    }
    roles(){
        const rows=load(this.rolesFile,[]);
        if(!Array.isArray(rows))fail("Проверьте локальный справочник.");
        return rows;
    }
    change(fn){
        fs.mkdirSync(this.dir,{recursive:true});
        const lock=this.rolesFile+".lock";
        let fd;
        try{fd=fs.openSync(lock,"wx",0o600);}catch{fail("Справочник занят. Обновите список.");}
        try{save(this.rolesFile,fn(this.roles()));}finally{fs.closeSync(fd);fs.unlinkSync(lock);}
    }
    file(id){
        if(!uuid(id))fail("Нет такого поручения.");
        return path.join(this.dir,id+".json");
    }
    create(row){
        fs.mkdirSync(this.dir,{recursive:true});
        fs.writeFileSync(this.file(row.id),JSON.stringify(row),{mode:0o600,flag:"wx"});
        this.cache=null;
    }
    get(id){return load(this.file(id),null);}
    set(row){save(this.file(row.id),row);this.cache=null;}
    rows(){
        const stamp=fs.statSync(this.dir,{throwIfNoEntry:false})?.mtimeMs;
        if(!stamp)return [];
        // save() atomically replaces journal files, changing the directory
        // timestamp. Bound this cache for filesystems with coarse timestamps.
        if(this.cache?.stamp===stamp&&Date.now()-this.cache.at<9500)return this.cache.rows;
        const rows=[];
        for(const name of fs.readdirSync(this.dir)){
            if(!name.endsWith(".json")||!uuid(name.slice(0,-5)))continue;
            try{const entry=this.get(name.slice(0,-5));if(entry?.id+".json"===name)rows.push(entry);}catch{}
        }
        rows.sort((a,b)=>b.at-a.at);
        for(const r of rows.slice(100))if(!r.expense&&!active.has(r.state)&&Date.now()-r.at>7*86400000){
            try{fs.unlinkSync(this.file(r.id));}catch{}
        }
        const recent=rows.slice(0,100);
        for(const row of rows.slice(100))if(active.has(row.state)&&row.at>Date.now()-86400000)recent.push(row);
        this.cache={at:Date.now(),stamp,rows:recent};
        return recent;
    }
}
const visibleRole=({key,name,host,id,title,aliases,reveal})=>({key,name,host,id,title,aliases,reveal});
const visibleJob=({id,name,host,threadId,at,changed,text,state,activity,answer,notify,ms,turn,expense,relay,reversed})=>
    ({id,name,host,threadId,at,changed,text,state,activity,answer,notify,ms,expense:!!expense,relayed:!!relay,
        reversed:!!reversed||!!expense?.reverse,canSteer:!!turn&&state==="running"});
class Office{
    constructor(root,desk,notify=()=>{}){
        this.desk=desk;
        this.scope=scopeOf(desk);
        this.storage=new Journal(root,this.scope);
        this.notify=notify;
        this.drafts=new Map();
        this.tracked=new Map();
        this.checking=new Map();
        this.closed=false;
    }
    guard(valid){
        if(this.closed||!valid()||scopeOf(this.desk)!==this.scope)fail("Профиль или подключение изменились. Откройте Harbor заново.");
    }
    host(key){
        const h=this.desk.hosts.get(key);
        if(!h?.spec.durable)fail("Проверьте компьютер и версию Harbor.");
        return h;
    }
    async resolve(role,valid,reveal=false){
        const h=this.host(role.host);
        if(!uuid(role.id))fail("Выберите чат.");
        await h.bridge.open();
        this.guard(valid);
        const gen=h.bridge.generation;
        const t=await h.bridge.call("handoff/specialist",{threadId:role.id,profile:role.profile,cwd:role.cwd,reveal},12000);
        this.guard(valid);
        if(h.bridge.generation!==gen||!uuid(t?.id)||!t.cwd||!/^[a-f0-9]{64}$/.test(t.profile)||
            role.profile&&t.profile!==role.profile||role.cwd&&!sameFolder(t.cwd,role.cwd))
            fail("Изменились профиль или проект. Проверьте специалиста.");
        return {...role,id:t.id,profile:t.profile,cwd:t.cwd,title:t.title,turn:t.active};
    }
    async bind(p,valid){
        const name=String(p.name||"").trim().replace(/\s+/g," ");
        if(name.length>48||!normalize(name))fail("Нужно имя до 48 знаков.");
        const r=await this.resolve({key:randomUUID(),host:p.host,id:p.id,name,aliases:aliases(p.aliases),reveal:p.reveal===true},valid);
        if(r.id!==p.id)fail("Этот чат уже перенесён. Выберите актуальный.");
        delete r.turn;
        this.storage.change(rows=>{
            const old=p.replace&&rows.find(i=>i.key===p.replace);
            if(p.replace&&!old)fail("Список изменился.");
            if(old)r.key=old.key;
            const keep=rows.filter(i=>i!==old);
            if(keep.length>=32||keep.some(i=>normalize(i.name)===normalize(name)||i.id===r.id&&i.host===r.host))
                fail("Имя или чат уже заняты. Проверьте список специалистов.");
            return [...keep,r];
        });
        return visibleRole(r);
    }
    async draft(p,client,valid){
        const text=typeof p.text==="string"?p.text.trim():"";
        if(!text||text.length>6000)fail("Введите поручение до 6000 знаков.");
        const roles=this.storage.roles(),choices=route(roles,text,p.role);
        if(choices.length!==1)return {choose:(choices.length?choices:roles).map(visibleRole)};
        const old=choices[0];
        const target=await this.resolve(old,valid);
        if(target.id!==old.id){
            this.storage.change(rows=>{
                if(!rows.some(i=>digest(i)===digest(old)))fail("Список обновился.");
                return rows.map(i=>i.key===old.key?{...i,id:target.id,title:target.title}:i);
            });
        }
        const role=this.storage.roles().find(i=>i.key===old.key);
        if(!role||role.id!==target.id||role.host!==old.host||role.profile!==old.profile||role.cwd!==old.cwd)fail("Список обновился.");
        const previous=p.follow&&this.storage.get(p.follow);
        if(p.follow&&(!previous||previous.threadId!==target.id||previous.host!==role.host||previous.role!==role.key))
            fail("Уточнение относится к другому чату.");
        const action=target.turn?previous?.turn===target.turn?"steer":"queue":"send";
        const id=randomUUID(),at=Date.now();
        for(const [k,d] of this.drafts)if(at-d.at>90000||this.drafts.size>=64)this.drafts.delete(k);
        this.drafts.set(id,{id,client,role,action,at,text,turn:target.turn,notify:p.notify===true});
        return {id,action,text,role:visibleRole(role),moved:old.id!==target.id};
    }
    async submit(id,client,valid){
        const draft=this.drafts.get(id);
        if(!draft||draft.client!==client||Date.now()-draft.at>90000)fail("Предложение уже использовано или устарело. Проверьте журнал.");
        this.drafts.delete(id);
        const {role,action,turn,text}=draft;
        const h=this.host(role.host),chat=await h.chat(role.id),gen=h.bridge.generation;
        const fence=async()=>{
            if(gen!==h.bridge.generation||!h.bridge.connected)fail("Соединение изменилось.");
            const fresh=await this.resolve(role,valid);
            if(fresh.id!==role.id||fresh.turn!==turn||!sameFolder(chat.meta.cwd,role.cwd)||chat.pending.size||
                !this.storage.roles().some(x=>digest(x)===digest(role))||gen!==h.bridge.generation)
                fail("Чат или задача изменились. Проверьте поручение.");
        };
        await fence();
        const a=await h.bridge.call("handoff/attach",{threadId:role.id});
        if(!a||a.protocol!==1||a.active!==turn||gen!==h.bridge.generation||chat.pending.size)fail("Проверьте текущий ответ и разрешения.");
        this.guard(valid);
        chat.subscribed=gen;
        if(turn&&!chat.turnId)chat.begin(turn);
        if((chat.turnId||null)!==(turn||null))fail("Задача уже сменилась.");
        const job={id,role:role.key,name:role.name,threadId:role.id,host:role.host,at:Date.now(),text:brief(text),
            state:"sending",notify:draft.notify,action,client,scope:digest([role.profile,role.cwd])};
        this.storage.create(job);
        let committed=false;
        try{
            const reply=await this.desk.perform({action,host:job.host,threadId:job.threadId,cwd:role.cwd,
                expectedTurnId:turn,text,nonce:id,beforeSubmit:async()=>{
                    await fence();
                    committed=true;
                }});
            if(!reply?.queued&&!reply?.turnId)throw Error("ack");
            job.turn=reply.turnId;
            job.state=reply.queued?"queued":"running";
            job.changed=Date.now();
            this.storage.set(job);
        }catch(e){
            job.state=committed?"unknown":"failed";
            job.activity=committed?"Нет подтверждения. Проверьте чат. Повтора не будет.":"Отправка остановлена до передачи.";
            this.storage.set(job);
            return visibleJob(job);
        }
        this.observe(job,chat);
        if(role.reveal)await this.resolve(role,valid,true).catch(()=>{});
        return visibleJob(job);
    }
    observe(job,chat){
        if(this.closed||this.tracked.has(job.id))return;
        const done=()=>{
            chat.waiters.off("change",tick);
            this.tracked.delete(job.id);
        };
        const tick=()=>{
            try{
                // Streaming deltas do not normally change the status. Avoid
                // reading the journal for each token.
                if(job.turn&&chat.turnId===job.turn&&chat.bridge.connected&&!chat.pending.size&&
                    job.state==="running"&&job.activity===(brief(chat.activity)||"В работе"))return;
                const existing=this.storage.get(job.id);
                if(!existing||!active.has(existing.state)||this.closed)return done();
                if(!chat.bridge.connected){
                    this.update(job,"unknown","Связь прервана. Сверю историю без повтора.");
                    return done();
                }
                if(!job.turn)job.turn=chat.queueClients.get(job.id)||(
                    chat.lastReply?.receipts?.includes(job.id)?chat.lastReply.turnId:undefined);
                if(!job.turn)return;
                if(chat.terminal?.id===job.turn&&["failed","interrupted"].includes(chat.terminal.status)){
                    this.update(job,"failed","Задача прервана или завершена с ошибкой.");
                    return done();
                }
                if(chat.closedTurns.has(job.turn)){
                    const receipt=chat.lastReply;
                    const answer=receipt?.turnId===job.turn&&[...chat.stream,...chat.stored].find(m=>m.key===receipt.key&&m.role==="assistant")?.text;
                    if(answer)this.update(job,"done","Ответ получен",brief(answer,1400));
                    else this.update(job,"unknown","Проверяю итог по истории.");
                    return done();
                }
                if(chat.turnId===job.turn)this.update(job,chat.pending.size?"question":"running",
                    chat.pending.size?"Нужно решение в чате":brief(chat.activity)||"В работе");
            }catch{done();}
        };
        this.tracked.set(job.id,done);
        chat.waiters.on("change",tick);
        tick();
    }
    update(job,state,activity,answer){
        if(job.state===state&&job.activity===activity&&job.answer===answer)return;
        Object.assign(job,{state,activity,answer,changed:Date.now()});
        this.storage.set(job);
        if(job.notify&&["question","done","failed"].includes(state)&&scopeOf(this.desk)===this.scope)this.notify(job);
    }
    async recover(job,valid){
        // Read receipts only. A timeout is never a reason to run the task again.
        const role=this.storage.roles().find(r=>r.key===job.role&&r.host===job.host&&r.id===job.threadId);
        if(!role||digest([role.profile,role.cwd])!==job.scope)return;
        const t=await this.resolve(role,valid);
        if(t.id!==role.id)return;
        const h=this.host(job.host);
        const page=await h.bridge.call("thread/turns/list",{threadId:role.id,limit:8,itemsView:"summary",sortDirection:"desc",deferImages:true});
        const hit=page.data?.find(x=>job.turn?x.id===job.turn:x.items?.some(i=>i.type==="userMessage"&&i.clientId===job.id));
        this.guard(valid);
        if(!hit||!active.has(this.storage.get(job.id)?.state))return;
        job.turn=hit.id;
        if(hit.status==="completed"){
            const answer=hit.items?.findLast(i=>i.type==="agentMessage"&&!i.delivery&&(!i.phase||i.phase==="final_answer"));
            this.update(job,"done","Завершено",brief(answer?.text,1400)||"Ответ доступен в чате.");
        }else if(["failed","interrupted"].includes(hit.status))this.update(job,"failed","Задача прервана или завершена с ошибкой.");
        else if(hit.id===t.turn){
            const chat=await h.chat(role.id);
            const a=await h.bridge.call("handoff/attach",{threadId:role.id});
            if(a.active===hit.id){
                if(!chat.turnId)chat.begin(hit.id);
                this.observe(job,chat);
            }
        }
    }
    snapshot(valid){
        const rows=this.storage.rows();
        for(const job of rows)if(job.role&&active.has(job.state)&&!this.tracked.has(job.id)&&Date.now()-job.at>12000&&
            !(this.checking.get(job.id)>Date.now())&&this.checking.size<120){
            const backoff=Math.min(900000,Math.max(20000,(Date.now()-job.at)/4));
            this.checking.set(job.id,Date.now()+backoff);
            void this.recover(job,valid).catch(()=>{});
        }
        for(const [k,v] of this.checking)if(v<Date.now())this.checking.delete(k);
        return {hosts:[...this.desk.hosts.values()].map(({spec:s})=>({id:s.id,name:s.name})),
            roles:this.storage.roles().map(visibleRole),jobs:rows.map(visibleJob)};
    }
    async handle(p,client,valid){
        this.guard(valid);
        if(!client)fail("Нужен доверенный вход.");
        switch(p.op){
        case "state":return this.snapshot(valid);
        case "financeStatus":case "financeStats":case "financePreview":case "financeConfirm":case "financeCheck":case "financeRelay":case "financeReverse":
            this.finance??=new (require("./finance").Finance)(this);
            return this.finance.handle(p,client,valid);
        case "list":{
            const r=await this.host(p.host).list({search:p.search,cursor:p.cursor});
            this.guard(valid);
            return {data:r.data.map(({id,title})=>({id,title})),next:r.next};
        }
        case "bind":return this.bind(p,valid);
        case "remove":this.storage.change(rows=>rows.filter(i=>i.key!==p.key));return {};
        case "draft":return this.draft(p,client,valid);
        case "submit":return this.submit(p.id,client,valid);
        case "call":{
            const row={id:randomUUID(),client,name:"Harbor",at:Date.now(),state:"call",text:"Звонок начат"};
            if(p.end){
                const start=this.storage.get(p.end);
                if(start?.client!==client||start.state!=="call"||start.ms!=null||start.end)fail("Звонок окончен.");
                row.ms=Math.max(0,row.at-start.at);
                row.text="Звонок окончен · "+require("./callLog").duration(row.ms);
                start.end=row.id;
                this.storage.set(start);
            }
            this.storage.create(row);
            return {id:row.id};
        }
        default:fail("Действие недоступно.");
        }
    }
    dispose(){
        this.closed=true;
        for(const stop of this.tracked.values())stop();
        this.drafts.clear();
    }
}
module.exports={Office,OfficeError,Journal,route,normalize,aliases,scopeOf,visibleJob};
