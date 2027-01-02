"use strict";
const path=require("node:path"),fs=require("node:fs");
const {createHash,randomUUID}=require("node:crypto");
const {Catalog,directory,summary,exclude}=require("./chatSpecialists");
const {sameFolder}=require("./deskActivity");
const {load,save}=require("./model");
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const uuid=x=>typeof x==="string"&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(x);
const active=new Set(["sending","queued","running","question","unknown"]);
const brief=(v,n=180,lines=false)=>String(v||"").replace(/\b(?:sk-|ghp_|github_pat_|Bearer\s+|ya29\.)[^\s]+/gi,"…")
    .replace(/((?:пароль|password|token|key|секрет|secret)\s*[:=]\s*)\S+/gi,"$1…").replace(/\r\n?/g,"\n")
    .replace(lines?/[^\S\n]+/g:/\s+/g," ").trim().slice(0,n);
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
    const named=roles.filter(r=>has(r.name)||r.chat&&has(r.title));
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
    roles(){return directory(this.dir,this.manual());}
    manual(){
        const rows=load(this.rolesFile,[]);
        if(!Array.isArray(rows))fail("Проверьте локальный справочник.");
        return rows;
    }
    change(fn){
        fs.mkdirSync(this.dir,{recursive:true});
        const lock=this.rolesFile+".lock";
        let fd;
        try{fd=fs.openSync(lock,"wx",0o600);}catch{fail("Справочник занят. Обновите список.");}
        try{save(this.rolesFile,fn(this.manual()));}finally{fs.closeSync(fd);fs.unlinkSync(lock);}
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
    markCall(client,end){
        const row={id:randomUUID(),client,name:"Harbor",at:Date.now(),state:"call",text:"Звонок начат"};
        if(end){
            const start=this.get(end);
            if(start?.client!==client||start.state!=="call"||start.ms!=null||start.end)fail("Звонок окончен.");
            row.ms=Math.max(0,row.at-start.at);
            row.text="Звонок окончен · "+require("./callLog").duration(row.ms);
            start.end=row.id;
            this.set(start);
        }
        this.create(row);
        return {id:row.id};
    }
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
const visibleRole=r=>{
    const {key,name,host,id,title,aliases,reveal,description,boundaries,instructions,topics,choice}=r;
    const chat=r.chat?{device:r.chat.device,project:r.chat.project,skills:r.chat.skills,learned:r.chat.learned,
        versions:r.chat.versions,external:r.chat.external,automatic:!!r.automatic,label:summary(r)}:undefined;
    return {key,name,host,id,title,aliases,reveal,description,boundaries,instructions,topics,choice,chat,revision:digest(r)};
};
const visibleJob=({id,name,host,threadId,at,changed,text,state,activity,answer,notify,ms,turn,expense,relay,reversed,selection,autoKey})=>
    ({id,name,host,threadId,at,changed,text,state,activity,answer,notify,ms,selection,automatic:!!autoKey,expense:!!expense,relayed:!!relay,
        reversed:!!reversed||!!expense?.reverse,canSteer:!!turn&&state==="running"});
class Office{
    constructor(root,desk,notify=()=>{}){
        this.desk=desk;
        this.scope=scopeOf(desk);
        this.storage=new Journal(root,this.scope);
        this.personal=new (require("./personalMemory").PersonalMemory)(this);
        this.vault=new (require("./knowledgeVault").KnowledgeVault)(this.storage.dir,()=>this.storage.roles());
        this.notify=notify;
        this.catalog=new Catalog(this);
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
    get advisor(){
        return this._advisor??=new (require("./officeAdvisor").Advisor)(this);
    }
    async models(host,valid){
        const h=this.host(host);
        await h.bridge.open();
        this.guard(valid);
        const generation=h.bridge.generation;
        const result=await h.bridge.call("model/list",{limit:100,includeHidden:false},12000);
        this.guard(valid);
        if(generation!==h.bridge.generation||!h.bridge.connected)fail("Подключение сменилось. Обновите список.");
        return require("./deskStatus").modelsOf(result?.data);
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
        let card;
        try{
            const fields=require("./specialistCard");
            fields.plain(name,48);fields.plain(p.aliases,1600);
            card=fields.card(p);
        }catch{fail("Проверьте размер полей специалиста и темы. Исключите пароли, адреса и ключи.");}
        if(card.choice?.model)try{
            require("./modelPolicy").choose(await this.models(p.host,valid),"",card.choice);
        }catch{fail("Для этого профиля модель недоступна.");}
        const r=await this.resolve({key:randomUUID(),host:p.host,id:p.id,name,aliases:aliases(p.aliases),reveal:p.reveal===true,...card},valid);
        if(r.id!==p.id)fail("Этот чат уже перенесён. Выберите актуальный.");
        delete r.turn;
        this.storage.change(rows=>{
            const old=p.replace&&this.storage.roles().find(i=>i.key===p.replace);
            if(p.replace&&(!old||p.revision&&p.revision!==digest(old)))fail("Список изменился.");
            if(old)r.key=old.key;
            if(old&&!p.revision&&["description","boundaries","instructions","topics","choice"].some(k=>old[k]&&p[k]===undefined))
                fail("Откройте свежую карточку специалиста.");
            const keep=rows.filter(i=>i.key!==old?.key);
            if(keep.some(i=>!old?.chat&&normalize(i.name)===normalize(name)||i.id===r.id&&i.host===r.host))
                fail("Имя или чат уже заняты. Проверьте список специалистов.");
            if(old?.chat&&(old.host!==r.host||old.id!==r.id))fail("Откройте карточку нужного чата.");
            return [...keep,r];
        });
        return visibleRole(r);
    }
    handsFree(client){
        // Per trusted mobile identity and office profile. No bearer secret in the UI.
        if(!client||client==="desktop")return false;
        const id=digest(["voice-device-v1",client]);
        const config=load(path.join(this.storage.dir,"voice-devices",id+".json"),null);
        return config?.enabled===true&&config?.id===id;
    }
    dispatchScope(client){
        return digest(["realtime-v1",this.scope,client,this.storage.roles()]);
    }
    async draft(p,client,valid,automatic){
        const tip=p.proposal?this.advisor.proposal(p.proposal):null;
        const text=automatic?.text||tip?.task||(typeof p.text==="string"?p.text.trim():"");
        if(!text||text.length>6000)fail("Введите поручение до 6000 знаков.");
        const roles=this.storage.roles(),choices=route(roles,text,tip?.role||p.role);
        if(choices.length!==1)return {choose:(choices.length?choices:roles).map(visibleRole)};
        const old=choices[0];
        const target=await this.resolve(old,valid);
        if(old.chat&&target.id!==old.id){
            await this.catalog.refresh(valid,true);
            fail("Чат продолжен. Проверьте нового получателя.");
        }
        if(automatic&&(target.id!==old.id||target.turn&&!automatic.queue))fail("Чат сменился или занят.");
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
        let selection;
        const pref=Object.hasOwn(p,"choice")?p.choice:role.choice;
        if(action==="send"&&pref){
            const models=await this.models(role.host,valid);
            try{selection=require("./modelPolicy").choose(models,text,pref);}
            catch{fail("Модель или усилие недоступны на этом ПК. Откройте настройки специалиста.");}
        }
        if(!this.storage.roles().some(x=>digest(x)===digest(role)))fail("Специалист изменился.");
        const id=randomUUID(),at=Date.now();
        for(const [k,d] of this.drafts)if(at-d.at>90000||this.drafts.size>=64)this.drafts.delete(k);
        this.drafts.set(id,{id,client,role,action,at,text,turn:target.turn,notify:p.notify===true,selection,proposal:tip?.id,automatic});
        return {id,action,text,role:visibleRole(role),moved:old.id!==target.id,selection,proposal:tip?.id};
    }
    async submit(id,client,valid){
        const draft=this.drafts.get(id);
        if(!draft||draft.client!==client||Date.now()-draft.at>90000)fail("Предложение уже использовано или устарело. Проверьте журнал.");
        this.drafts.delete(id);
        const {role,action,turn,text}=draft;
        if(draft.proposal){
            this.advisor.proposal(draft.proposal);
            // Separate preview ids per device, a single durable receipt id.
            id=draft.proposal;
        }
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
        const job={id,role:role.key,name:role.chat?role.title:role.name,threadId:role.id,host:role.host,at:Date.now(),text:brief(text),selection:draft.selection,
            state:"sending",notify:draft.notify,action,client,scope:digest([role.profile,role.cwd])};
        if(draft.proposal)this.advisor.proposal(draft.proposal);
        if(draft.automatic){
            // Recheck synchronously next to the exclusive receipt creation, including
            // new handoff identifiers after a reconnect. Never retry a lost ack.
            this.guard(valid);
            job.autoKey=draft.automatic.key;
            job.text=brief(draft.automatic.question);
            this.storage.cache=null;
            if(this.storage.rows().some(j=>j.autoKey===job.autoKey&&(active.has(j.state)||job.at-j.at<90000)))
                fail("Такое поручение уже есть. Проверьте журнал.");
        }
        try{this.storage.create(job);}catch{fail("Не удалось создать поручение. Сначала проверьте журнал.");}
        let committed=false;
        try{
            const reply=await this.desk.perform({action,host:job.host,threadId:job.threadId,cwd:role.cwd,
                expectedTurnId:turn,text,nonce:id,choice:draft.selection&&{model:draft.selection.model,effort:draft.selection.effort},beforeSubmit:async()=>{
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
                    if(answer)this.update(job,"done","Ответ получен",brief(answer,1400,true));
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
            this.update(job,"done","Завершено",brief(answer?.text,1400,true)||"Ответ доступен в чате.");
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
        return {directory:Object.fromEntries(this.catalog.state),excluded:directory(this.storage.dir,undefined,true).map(visibleRole),
            hosts:[...this.desk.hosts.values()].map(({spec:s})=>({id:s.id,name:s.name,local:!!s.local})),
            roles:this.storage.roles().map(visibleRole),jobs:rows.map(visibleJob)};
    }
    async handle(p,client,valid){
        this.guard(valid);
        if(!client)fail("Нужен доверенный вход.");
        switch(p.op){
        case "rescan":await this.catalog.refresh(valid,true);this.guard(valid);return {};
        case "restoreRole":{
            const r=directory(this.storage.dir,undefined,true).find(i=>i.key===p.key);
            if(!r||p.revision!==digest(r))fail("Список изменился.");
            this.storage.change(rows=>{exclude(this.storage.dir,r.chat.autoKey,false);return rows;});
            return {};
        }
        case "state":
            void this.catalog.refresh(valid);
            return {...this.snapshot(valid),dispatchScope:this.dispatchScope(client),handsFree:this.handsFree(client),voiceDevice:digest(["voice-preference",this.scope,client])};
        case "welcomeAudio":return {wav:await require("./welcomeAudio").welcomeAudio()};
        case "models":return {models:await this.models(p.host,valid)};
        case "personal":return this.personal.handle(p,valid);
        case "conversation":return this.advisor.read(p);
        case "ask":return this.advisor.ask(p,client,valid);
        case "stopAnswer":return this.advisor.stop(p.id);
        case "knowledge":return this.vault.status();
        case "mapView":{
            const file=path.join(this.storage.dir,"display",digest(client)+".json");
            if(typeof p.show==="boolean")save(file,{show:p.show});
            return {show:load(file,null)?.show===true};
        }
        case "hideObsidian":{
            if(this.vault.config()?.visual)this.vault.change({visual:false});
            return {};
        }
        case "lookup":{
            if(typeof p.text!=="string"||p.text.length>500)fail("Уточните запрос.");
            if(p.focus!==undefined&&(typeof p.focus!=="string"||!/^[a-z0-9-]{1,160}$/.test(p.focus)))fail("Проверьте ссылку на заметку.");
            const topics=p.role?this.storage.roles().find(r=>r.key===p.role)?.topics||[]:undefined;
            return this.vault.search(p.text,{topics,limit:12,focus:p.focus,visual:p.visual!==false});
        }
        case "event":{
            try{this.vault.record(p);return this.vault.status();}
            catch{fail("Проверьте тему, уникальность ключа и поля. Нужен обычный текст от 4 до 220 знаков без команд и личных данных. Проверьте, не изменилась ли запись.");}
            break;
        }
        case "financeStatus":case "financeStats":case "financePreview":case "financeConfirm":case "financeCheck":case "financeRelay":case "financeReverse":
            this.finance??=new (require("./finance").Finance)(this);
            return this.finance.handle(p,client,valid);
        case "list":{
            const r=await this.host(p.host).list({search:p.search,cursor:p.cursor});
            this.guard(valid);
            return {data:r.data.map(({id,title})=>({id,title})),next:r.next};
        }
        case "bind":return this.bind(p,valid);
        case "remove":{
            const r=this.storage.roles().find(i=>i.key===p.key);
            if(r?.chat){
                if(p.revision!==digest(r))fail("Карточка изменилась.");
                this.storage.change(rows=>{exclude(this.storage.dir,r.chat.autoKey);return rows;});
                return {};
            }
            this.storage.change(rows=>rows.filter(i=>{
            if(i.key!==p.key)return true;
            if(p.revision&&p.revision!==digest(i))fail("Карточка изменилась.");
            return false;
            }));return {};
        }
        case "draft":return this.draft(p,client,valid);
        case "submit":return this.submit(p.id,client,valid);
        case "call":return this.storage.markCall(client,p.end);
        default:fail("Действие недоступно.");
        }
    }
    dispose(){
        this.closed=true;
        this._advisor?.dispose();
        this.personal.specialist.cancel();
        this.vault.close();
        for(const stop of this.tracked.values())stop();
        this.drafts.clear();
    }
}
module.exports={Office,OfficeError,Journal,route,normalize,aliases,scopeOf,visibleJob};
