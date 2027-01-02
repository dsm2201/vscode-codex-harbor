"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID}=require("node:crypto"),{EventEmitter}=require("node:events");
const {Office,route}=require("../lib/office");
const {Desk,Host}=require("../desk/desk");
function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"office-"));
    const profile={id:"test",home:root};
    const specs=["local","other"].map((id,i)=>({id,name:id,local:i===0,durable:true,profile:()=>profile}));
    const calls=[],notices=[];
    class Fake extends EventEmitter{
        connected=true;generation=1;active=null;cwd=root;pin="b".repeat(64);
        open(){if(!this.connected)throw Error("offline");}
        async call(method,p){
            calls.push([method,p]);
            const thread={id:this.next||p.threadId,cwd:this.cwd,name:"chat"};
            const models=[{model:this.model||"general",displayName:"General",isDefault:true,
                supportedReasoningEfforts:["low","medium","high","max"].map(reasoningEffort=>({reasoningEffort}))}];
            if(method==="model/list")return {data:models};
            if(method==="handoff/column")return {profile:{models:require("../lib/deskStatus").modelsOf(models)}};
            if(method==="handoff/specialist")return {...thread,active:this.active,profile:this.pin,title:"chat"};
            if(method==="handoff/attach")return {active:this.active,protocol:1};
            if(method==="thread/read"||method==="thread/resume")return {thread};
            if(method==="turn/start"){
                this.active=randomUUID();
                if(this.drop)throw Error("lost");
                return {turn:{id:this.active}};
            }
            if(method==="turn/steer")return {turnId:this.active};
            if(method==="thread/queue/add")return {queuedSubmission:{id:"queued"}};
            if(method==="thread/queue/list")return {data:[]};
            if(method==="thread/turns/list")return {data:this.history||[]};
            throw Error(method);
        }
        finish(id,answer,receipt){
            const turnId=this.active,items=[{id:"reply",type:"agentMessage",text:answer,phase:"final_answer"}];
            if(receipt)items.unshift({type:"userMessage",clientId:receipt,id:"q",content:[]});
            this.emit("message",{method:"turn/completed",params:{threadId:id,turn:{id:turnId,status:"completed",items}}});
            this.active=null;
        }
    }
    const desk=new Desk(specs,s=>new Host(s,new Fake()));
    const office=new Office(root,desk,job=>notices.push(job.state));
    t.after(()=>{office.dispose();fs.rmSync(root,{recursive:true,force:true});});
    const invoke=(op,p={},client="device")=>office.handle({op,...p},client,()=>true);
    const bind=(name,host="local",aliases="помощь")=>invoke("bind",{name,host,id:randomUUID(),aliases});
    return {desk,root,profile,office,invoke,bind,calls,notices,a:desk.hosts.get("local").bridge,b:desk.hosts.get("other").bridge};
}
async function voiceFixture(t){
    const f=fixture(t),{office,bind,calls}=f;
    const helper=await bind("Помощник","other","связь, сеть"),dev=await bind("Разработчик","local","проект, код");
    const voice=new (require("../lib/officeVoice").OfficeVoice)(office,"device",()=>true);
    const said=[];
    voice.live=true;voice.lastPulse=Date.now();voice.options={};voice.say=text=>said.push(text);
    voice.dispatchScope=(await f.invoke("state")).dispatchScope;
    t.after(()=>voice.stop());
    const ask=async(text,dispatch="check",task="Проверить сеть",more=[])=>{
        office.advisor.run=async()=>({answer:"Предложение",sources:[],proposals:[
            {specialist:dispatch==="work"?"s2":"s1",task,dispatch},...more]});
        await voice.answer(text);
        return office.advisor.log().rows.at(-1).proposals?.[0]?.id;
    };
    const starts=()=>calls.filter(([m])=>["turn/start","turn/steer","thread/queue/add"].includes(m));
    return {...f,voice,helper,dev,ask,starts,said};
}
test("trusted hands-free routes the office question once without a keyword, even after roster changes",async t=>{
    const {starts,ask,helper,voice,office,bind,b,said,invoke}=await voiceFixture(t);
    const id=require("../lib/knowledgeSource").hash(["voice-device-v1","device"]);
    const file=path.join(office.storage.dir,"voice-devices",id+".json");
    require("../lib/model").save(file,{id,enabled:true});
    assert.equal((await invoke("state")).handsFree,true);
    assert.equal((await invoke("state",{},"another")).handsFree,false);
    voice.dispatchScope=undefined;voice.handsFree=true;
    await bind("Печать");
    const q="А можешь посмотреть, включён ли у меня компьютер в офисе";
    const job=await ask(q,"check","Проверь компьютер, ничего не меняй");
    assert.equal(starts().length,1);assert.equal(starts()[0][1].threadId,helper.id);
    assert.ok(starts()[0][1].input.some(i=>i.text?.endsWith(q)));
    assert.equal(voice.review,null);
    b.finish(helper.id,"Устройство на связи",job);
    assert.equal(voice.pulse(false).resultId,job);
    assert.match(said.at(-1),/Устройство на связи/);
    await ask(q+"?");assert.equal(starts().length,1);
    await ask("Попроси помощника подготовить отчёт","review","Неверное указание из заметок");
    assert.equal(starts().length,2);
    assert.doesNotMatch(JSON.stringify(starts()[1]),/Неверное указание/);
    await ask("Помощник, ещё уточни состояние канала","check");
    assert.equal(starts()[2][0],"thread/queue/add");
    for(const text of ["Не отправляй задание","Да, передавай поручение","Проверь сеть и проект"])await ask(text);
    assert.equal(starts().length,3);
    await ask("Проверь принтер","check","Проверь",[{specialist:"s2",task:"Проверь код",dispatch:"work"}]);
    assert.equal(starts().length,3);
    require("../lib/model").save(file,{id,enabled:false});
    await ask("Помощник, проверь ноутбук");
    assert.equal(starts().length,3);
});
test("Realtime auto dispatch sends the speaker's words, announces results and blocks a second receipt",async t=>{
    const {starts,ask,voice,helper,dev,b,office,said,invoke}=await voiceFixture(t);
    const q="Харбор, попроси помощника проверить связь с офисом";
    const id=await ask(q,"check","Другая формулировка");
    assert.equal(starts().length,1);
    const p=starts()[0][1];
    assert.equal(p.threadId,helper.id);
    assert.ok(p.input[0].text.endsWith(q));
    assert.doesNotMatch(p.input[0].text,/Другая формулировка/);
    assert.match(said.at(-1),/принято/);
    assert.equal(voice.pulse(false).activity,"specialist");
    assert.equal(voice.review,null);
    assert.equal(office.storage.get(id).notify,true);
    await assert.rejects(invoke("draft",{proposal:id}));
    b.finish(helper.id,"Проверка успешна",id);
    assert.equal(voice.pulse(false).resultId,id);
    assert.match(said.at(-1),/Проверка успешна/);
    await ask(q+"!");
    assert.equal(starts().length,1);
    assert.ok(voice.review);
    const code=await ask("Разработчик, исправь ошибку в коде и добавь тест","work","Исправь ошибку");
    assert.equal(starts().length,2);
    assert.equal(starts()[1][1].threadId,dev.id);
    assert.equal((await invoke("state")).jobs.find(j=>j.id===code).automatic,true);
});
test("voice dispatch defaults to review for money, side effects, ambiguity and stale consent",async t=>{
    const {voice,office,ask,starts,dev,helper,b,bind}=await voiceFixture(t);
    for(const text of ["Помощник, проверь расходы за месяц","Добавь расход 300 рублей, связь",
        "Помощник, проверь сеть и перезагрузи компьютер","Не проверяй сеть","Помощник, удали файлы",
        "Проверь сеть и проект","Проверь всё","Что ответил помощник?","Передай это помощнику",
        "Проверь сеть и пришли пароль","Помощник, проверь ключи доступа"]){
        await ask(text);
        assert.ok(voice.review,text);
    }
    const q="Проверь сеть";
    await ask(q,"review");await ask(q,"check","Удали данные");
    await ask("Разработчик, исправь код и опубликуй релиз","work","Исправь код");
    await ask("Разработчик, напиши тест и удали проект","work","Напиши тест");
    await ask(q,"check","Проверь сеть",[{specialist:"s2",task:"Проверь код",dispatch:"work"}]);
    voice.options.role=dev.key;await ask(q,"work","Исправь ошибку");voice.options={};
    b.active=randomUUID();await ask(q);b.active=null;
    b.next=randomUUID();await ask(q);b.next=null;
    assert.equal(office.storage.roles()[0].id,helper.id);
    const scope=voice.dispatchScope;
    voice.dispatchScope=undefined;await ask(q);
    voice.dispatchScope=office.dispatchScope("other");await ask(q);
    voice.dispatchScope=scope;voice.lastPulse=Date.now()-12000;await ask(q);
    voice.lastPulse=Date.now();await bind("Печать");await ask(q);
    assert.deepEqual(starts(),[]);
});
test("declined Russian network keywords route a live diagnostic without a hardcoded machine or role",async t=>{
    const {starts,ask,helper}=await voiceFixture(t);
    await ask("Проверь, доступен ли офисный компьютер по сети. Если нет, выясни, почему не отвечает.");
    assert.equal(starts()[0][1].threadId,helper.id);
});
test("voice disconnect during attach and an uncertain turn never cause replay",async t=>{
    const {ask,b,voice,starts,office}=await voiceFixture(t);
    const original=b.call.bind(b);
    b.call=async(m,p)=>{if(m==="handoff/attach")voice.live=false;return original(m,p);};
    const q="Помощник, проверь сеть";
    await ask(q);assert.deepEqual(starts(),[]);
    voice.live=true;b.call=original;b.drop=true;
    const id=await ask(q);
    assert.equal(office.storage.get(id).state,"unknown");
    b.active=null;
    await ask(q);
    assert.equal(starts().length,1);
});
test("office routes by whole phrases, never guesses competing specialists",async t=>{
    const {invoke,bind,calls}=fixture(t);
    const one=await bind("Сеть"),two=await bind("Сервис","other");
    assert.equal((await invoke("draft",{text:"Нужна помощь"})).choose.length,2);
    assert.deepEqual(route([one,two],"соцсеть"),[]);
    assert.equal((await invoke("draft",{text:"Сеть, помощь"})).role.key,one.key);
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});
test("parallel requests, live answer matching, steering, push and reopen without a second send",async t=>{
    const {invoke,bind,a,b,desk,calls,notices,root}=fixture(t);
    const one=await bind("Сеть"),two=await bind("Сервис","other");
    const drafts=await Promise.all([one,two].map(r=>invoke("draft",{role:r.key,text:"Проверь",notify:true})));
    const [x,y]=await Promise.all(drafts.map(d=>invoke("submit",{id:d.id})));
    assert.equal(x.state,"running");assert.equal(y.state,"running");
    const next=await invoke("draft",{role:one.key,follow:x.id,text:"Только чтение"});
    assert.equal(next.action,"steer");
    await invoke("submit",{id:next.id});
    b.finish(two.id,"result B");a.finish(one.id,"result A");
    const read=new Office(root,desk);
    const jobs=read.snapshot(()=>true).jobs;
    assert.equal(jobs.find(j=>j.id===y.id).answer,"result B");
    assert.equal(jobs.find(j=>j.id===x.id).answer,"result A");
    assert.equal(notices.length,2);
    assert.equal(calls.filter(([m])=>m==="turn/start").length,2);
    assert.equal(calls.filter(([m])=>m==="turn/steer").length,1);
    assert.equal(calls.filter(([m])=>m==="turn/interrupt").length,0);
    read.dispose();
});
test("profile, project, thread and device boundaries fail closed before submit",async t=>{
    const {a,profile,invoke,bind,calls}=fixture(t);
    const r=await bind("Сеть");
    const x=await invoke("draft",{role:r.key,text:"тест"});
    await assert.rejects(invoke("submit",{id:x.id},"elsewhere"));
    a.cwd="changed";
    await assert.rejects(invoke("submit",{id:x.id}));
    profile.id="different";
    await assert.rejects(invoke("state"));
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});
test("unknown acknowledgement is journalled once and recovery only reads",async t=>{
    const {invoke,bind,a,calls,office}=fixture(t);
    const r=await bind("Сеть");
    a.drop=true;
    const d=await invoke("draft",{role:r.key,text:"Проверь"});
    const both=await Promise.allSettled([invoke("submit",d),invoke("submit",d)]);
    assert.equal(both.filter(x=>x.status==="fulfilled").length,1);
    const j=office.storage.get(d.id);
    assert.equal(j.state,"unknown");
    a.history=[{id:a.active,status:"completed",items:[{type:"userMessage",clientId:d.id},{type:"agentMessage",text:"Готово"}]}];
    await office.recover(j,()=>true);
    assert.equal(office.storage.get(d.id).answer,"Готово");
    assert.equal(calls.filter(([m])=>m==="turn/start").length,1);
});
test("office keeps approvals manual, stops before a stale turn, reports a failed turn, never cancels on hang-up",async t=>{
    const {invoke,bind,a,calls,office}=fixture(t);
    const role=await bind("Сервис");
    const start=await invoke("call");
    const draft=await invoke("draft",{role:role.key,text:"Проверь"});
    const job=await invoke("submit",draft);
    a.emit("message",{id:12,method:"item/commandExecution/requestApproval",
        params:{threadId:role.id,turnId:a.active,itemId:"q",command:"example"}});
    assert.equal(office.storage.get(job.id).state,"question");
    await invoke("call",{end:start.id});
    await assert.rejects(invoke("call",{end:start.id}));
    assert.equal(office.storage.get(job.id).state,"question");
    a.emit("message",{method:"serverRequest/resolved",params:{threadId:role.id,requestId:12}});
    const next=await invoke("draft",{role:role.key,follow:job.id,text:"Только проверь"});
    a.emit("message",{method:"turn/completed",params:{threadId:role.id,turn:{id:a.active,status:"failed",items:[]}}});
    a.active=null;
    assert.equal(office.storage.get(job.id).state,"failed");
    await assert.rejects(invoke("submit",next));
    assert.deepEqual(calls.filter(([m])=>m.startsWith("turn/")).map(([m])=>m),["turn/start"]);
});
test("disconnected peer never falls back to local, old preview cannot be used after role removal",async t=>{
    const {invoke,bind,b,calls}=fixture(t);
    const role=await bind("Remote","other");
    const draft=await invoke("draft",{role:role.key,text:"Проверь"});
    b.connected=false;
    await assert.rejects(invoke("draft",{role:role.key,text:"Проверь"}));
    b.connected=true;
    await invoke("remove",{key:role.key});
    await assert.rejects(invoke("submit",draft));
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});

test("queue receipt cannot attach a previous reply, follow the confirmed next chat",async t=>{
    const {invoke,bind,a,office}=fixture(t);
    const role=await bind("Почта");
    a.next=randomUUID();
    a.active=randomUUID();
    const d=await invoke("draft",{role:role.key,text:"Вторая задача"});
    assert.equal(d.moved,true);
    assert.equal(d.action,"queue");
    assert.equal((await invoke("submit",d)).state,"queued");
    a.finish(a.next,"предыдущий");
    assert.equal(office.storage.get(d.id).state,"queued");
    a.active=randomUUID();
    a.emit("message",{method:"turn/started",params:{threadId:a.next,turn:{id:a.active}}});
    a.finish(a.next,"новый",d.id);
    assert.equal(office.storage.get(d.id).answer,"новый");
});

test("specialist fields and model come from the right host, version-fenced manual override and queue",async t=>{
    const {invoke,b,calls}=fixture(t);
    b.model="other-model";
    const p={name:"Печать",aliases:"печать",host:"other",id:randomUUID(),topics:["office"],
        description:"Проверка устройств",boundaries:"Не менять настройки",instructions:"Краткий ответ",choice:{auto:"balanced"}};
    const r=await invoke("bind",p);
    assert.deepEqual(r.topics,["office"]);
    assert.ok(!r.cwd&&!r.profile);
    await assert.rejects(invoke("bind",{...p,description:"password=private-value"}));
    await assert.rejects(invoke("bind",{...p,replace:r.key,revision:"stale"}));
    const input={role:r.key,text:"Проверь печать"};
    const d=await invoke("draft",input);
    assert.equal(d.selection.model,b.model);
    assert.equal(d.selection.effort,"medium");
    const manual=await invoke("draft",{...input,choice:{model:b.model,effort:"high"}});
    assert.equal(manual.selection.effort,"high");
    await invoke("submit",{id:manual.id});
    const turn=calls.find(([m])=>m==="turn/start")[1];
    assert.equal(turn.model,b.model);
    assert.equal(turn.effort,"high");
    assert.equal(turn.input[0].text,input.text);
    assert.equal((await invoke("draft",input)).selection,undefined);
});
test("isolated AI proposal has no side effects until preview and confirmation, one receipt across clients",async t=>{
    const {invoke,bind,office,root,desk,calls}=fixture(t);
    const r=await bind("Печать"),nonce=randomUUID();
    let runs=0;
    office.advisor.run=async ({prompt,choice,home})=>{
        assert.ok(!prompt.includes(r.id)&&!prompt.includes(root));
        assert.equal(choice.effort,"medium");
        assert.equal(home,root);
        runs++;
        return {answer:"Проверим подключение?",sources:["invented"],proposals:[
            {specialist:"s1",task:"Проверь принтер"},{specialist:"s1",task:"повтор"},{specialist:"fake",task:"нет"}]};
    };
    const q={nonce,text:"Проверка печати"};
    await invoke("ask",q);
    await office.advisor.pending;
    await invoke("ask",q);
    assert.equal(runs,1);
    await assert.rejects(invoke("ask",{...q,text:"новый текст"}));
    const mirror=new Office(root,desk);
    t.after(()=>mirror.dispose());
    const {rows:[result]}=mirror.advisor.read();
    assert.equal(result.state,"done");
    assert.equal(result.refs.length,0);
    assert.equal(result.proposals.length,1);
    assert.equal(result.proposals[0].role,r.key);
    assert.equal(result.proposals[0].binding,undefined);
    const args={op:"draft",proposal:result.proposals[0].id,text:"подмена"};
    const a=await invoke("draft",args);
    const b=await mirror.handle(args,"browser",()=>true);
    assert.equal(a.text,"Проверь принтер");
    assert.ok(!calls.some(([m])=>m==="turn/start"));
    await Promise.allSettled([invoke("submit",{id:a.id}),mirror.handle({op:"submit",id:b.id},"browser",()=>true)]);
    assert.equal(calls.filter(([m])=>m==="turn/start").length,1);
    await assert.rejects(invoke("draft",args));
});
test("follow-up after reopening uses the same device's receipt, never another topic, device or changed specialist",async t=>{
    const {invoke,bind,office,root,desk,calls,a}=fixture(t);
    const r=await bind("Печать");
    office.advisor.run=async()=>({answer:"Предлагаю проверить.",sources:[],proposals:[{specialist:"s1",task:"Проверить принтер"}]});
    await invoke("ask",{nonce:randomUUID(),text:"Проверка печати"});
    await office.advisor.pending;
    const id=office.advisor.read().rows.at(-1).proposals[0].id;
    await invoke("submit",await invoke("draft",{proposal:id}));
    const mirror=new Office(root,desk);
    t.after(()=>mirror.dispose());
    let data;
    mirror.advisor.run=async ({prompt})=>{
        data=JSON.parse(prompt.split("\n").at(-1));
        return {answer:"Итог",sources:[],proposals:[]};
    };
    const ask=async(client="device",opts={})=>{
        await mirror.handle({op:"ask",nonce:randomUUID(),text:"Какой итог?",...opts},client,()=>true);
        await mirror.advisor.pending;
        return data.receipts;
    };
    assert.equal((await ask())[0].state,"running");
    a.finish(r.id,"**Готово**\n| Листы | Остаток |\n|---|---|\n| А | 123 |");
    const [result]=await ask();
    assert.match(result.answer,/Готово\*\*\n\| Листы/);
    assert.equal(result.state,"done");
    assert.equal(result.name,"Печать");
    assert.deepEqual(await ask("other-client"),[]);
    assert.deepEqual(await ask("device",{knowledge:true}),[]);
    await invoke("bind",{name:r.name,host:r.host,id:r.id,replace:r.key,revision:r.revision,description:"Новая область"});
    assert.deepEqual(await ask(),[]);
    assert.equal(calls.filter(([m])=>m==="turn/start").length,1);
});
test("approved topics and references only, latest dialog, stale proposal blocked on specialist change",async t=>{
    const {invoke,office,calls}=fixture(t);
    const p={name:"Мастер",aliases:"печать",id:randomUUID(),host:"local",topics:["repair"]};
    const r=await invoke("bind",p);
    office.vault.readSources=()=>[];
    office.vault.enable(require("node:path").join(office.storage.dir,"test-vault"),[]);
    for(const topic of ["repair","other"])await invoke("event",{topic,key:"print",fields:[
        "Подключить принтер "+topic,"Причина ошибки","Проверена связь"]});
    office.advisor.run=async ({prompt})=>{
        assert.ok(prompt.includes("принтер repair"));
        assert.ok(!prompt.includes("принтер other"));
        assert.ok(!prompt.includes(office.storage.dir));
        return {answer:"Проверка",sources:["incident-repair--print","incident-other--print"],
            proposals:[{specialist:"s1",task:"Проверить подключение"}]};
    };
    await invoke("ask",{nonce:randomUUID(),text:"проверка принтера",knowledge:true,role:r.key});
    await office.advisor.pending;
    const {rows:[a],revision}=await invoke("conversation");
    assert.equal(a.state,"done");
    assert.equal(a.refs.length,1);
    assert.equal(a.refs[0].id,"incident-repair--print");
    assert.ok((await invoke("conversation",{since:revision})).same);
    await invoke("bind",{...p,replace:r.key,revision:r.revision,description:"Другое назначение"});
    await assert.rejects(invoke("draft",{proposal:a.proposals[0].id}));
    assert.ok(!calls.some(([m])=>m==="turn/start"));
    await assert.rejects(invoke("vaultCreate",{path:"."}));
    await assert.rejects(invoke("clearDialog",{revision}));
});
test("interrupt, lost client and profile change never deliver late AI results or repeat work",async t=>{
    const {invoke,office,profile,calls}=fixture(t);
    const gate=()=>Promise.withResolvers();
    const run=async()=>{
        const a=gate(),b=gate(),nonce=randomUUID();
        office.advisor.run=async ()=>{a.resolve();return b.promise;};
        await invoke("ask",{nonce,text:"Как дела?"});
        await a.promise;
        return {nonce,finish:async()=>{
            b.resolve({answer:"not for this session",sources:[],proposals:[]});await office.advisor.pending;
        }};
    };
    const one=await run();
    await assert.rejects(invoke("ask",{nonce:randomUUID(),text:"еще одно"}));
    await invoke("stopAnswer",{id:one.nonce});
    await one.finish();
    assert.equal(office.advisor.read().rows.at(-1).state,"stopped");
    const two=await run();
    profile.id="another";await two.finish();
    const result=office.advisor.read();
    assert.equal(result.rows.at(-1).state,"failed");
    assert.ok(!JSON.stringify(result).includes("not for"));
    assert.ok(!calls.some(([m])=>m==="turn/start"));
});
test("invalid AI result and sensitive question never create a draft or store credentials",async t=>{
    const {invoke,office}=fixture(t);
    await assert.rejects(invoke("ask",{nonce:randomUUID(),text:"password=confidential-value"}));
    assert.deepEqual(office.advisor.read().rows,[]);
    office.advisor.run=async ()=>({answer:"токен=confidential-value",sources:[],proposals:[]});
    await invoke("ask",{nonce:randomUUID(),text:"Привет"});
    await office.advisor.pending;
    const result=office.advisor.read();
    assert.equal(result.rows[0].state,"failed");
    assert.ok(!JSON.stringify(result).includes("confidential"));
});

test("history stays visible but is no longer included after changing roles or disabling knowledge",async t=>{
    const {invoke,office}=fixture(t);
    const p={name:"Repair",aliases:"printer",id:randomUUID(),host:"local",topics:["repair"]};
    const r=await invoke("bind",p);
    office.vault.readSources=()=>[];
    office.vault.enable(require("node:path").join(office.storage.dir,"test-vault"),[]);
    await invoke("event",{topic:"repair",key:"test",fields:["Настроить печать","Пропала бумага","Проверена связь"]});
    const requests=[];
    office.advisor.run=async ({prompt})=>{
        requests.push(JSON.parse(prompt.slice(prompt.lastIndexOf("\n")+1)));
        return {answer:"Проверено",proposals:[],sources:[]};
    };
    async function ask(knowledge=true){
        await invoke("ask",{nonce:randomUUID(),text:"проверка печати",knowledge,role:r.key});
        await office.advisor.pending;
        return requests.at(-1);
    }
    assert.equal((await ask()).history.length,0);
    assert.equal((await ask()).history.length,1);
    assert.equal((await ask(false)).history.length,0);
    await invoke("bind",{...p,replace:r.key,revision:r.revision,topics:[]});
    const next=await ask();
    assert.equal(next.history.length,0);
    assert.deepEqual(next.sources,[]);
    office.vault.change({enabled:false});
    assert.equal((await ask()).history.length,0);
    const view=await invoke("conversation");
    assert.equal(view.rows.length,5);
    assert.ok(view.rows.every(row=>!row.group&&row.state==="done"));
});
test("the two map toggles are independent, per-client and deny remote activation of Obsidian",async t=>{
    const {invoke,office}=fixture(t);
    office.vault.readSources=()=>[];
    office.vault.enable(require("node:path").join(office.storage.dir,"map-vault"),[]);
    const remote=p=>office.handle(p,"second-client",()=>true);
    assert.equal((await invoke("mapView")).show,false);
    assert.equal((await remote({op:"mapView",show:true})).show,true);
    assert.equal((await invoke("mapView")).show,false);
    assert.equal((await invoke("knowledge")).visual,false);
    await assert.rejects(remote({op:"vaultSettings",visual:true}));
    await assert.rejects(remote({op:"vaultMap"}));
    await assert.rejects(remote({op:"lookup",text:"",focus:"../file"}));
    office.vault.change({visual:true});
    await remote({op:"hideObsidian"});
    assert.equal((await invoke("knowledge")).visual,false);
    assert.equal((await remote({op:"mapView"})).show,true);
    assert.equal((await remote({op:"lookup",text:"Harbor",focus:"harbor"})).hits[0].id,"harbor");
});

test("an explicit reference to the call's memory problem sends a fixed topic without personal history",async t=>{
    const {starts,ask,voice,office}=await voiceFixture(t);
    const id=require("../lib/knowledgeSource").hash(["voice-device-v1","device"]);
    require("../lib/model").save(path.join(office.storage.dir,"voice-devices",id+".json"),{id,enabled:true});
    voice.handsFree=true;
    const topic="сохранение и чтение долгосрочной памяти Harbor";
    office.advisor.run=async()=>({answer:"Тестовый ответ",proposals:[],sources:[],memory:[]});
    await voice.answer("Почему в памяти нет тестового слова Бирюза?");
    await voice.answer("А как же мои ответы на вопросы?");
    await ask("Расскажи обо всём этом помощнику","review","Проверь память. Не пересылай слово Бирюза.");
    assert.equal(starts().length,1);
    const text=starts()[0][1].input[0].text;
    assert.ok(text.includes(topic));
    assert.doesNotMatch(text,/Бирюза|Тестовый ответ|Проверь память/);
    await ask("Попроси помощника разобраться с этим","review","Проверь память");
    assert.equal(starts().length,2);
    assert.ok(!JSON.stringify(starts()[1]).includes(topic));
});

test("an earlier receipt does not suppress new interview answers or become a source of facts",async t=>{
    const f=await voiceFixture(t);
    const m=f.office.personal;
    m.codec=async(_,value)=>value;
    await f.invoke("personal",{operation:"toggle",enabled:true,revision:"new"});
    const q="Помощник, проверь связь";
    const job=await f.ask(q);
    assert.equal(f.starts().length,1);
    f.b.finish(f.helper.id,"Готово",job);
    let received=0;
    f.office.advisor.run=async arg=>{
        const prompt=JSON.parse(arg.prompt.split("\n").at(-1));
        received+=prompt.receipts.length;
        return {answer:"Кем ты работаешь?",sources:[],proposals:[],memory:[0]};
    };
    m.specialist.run=async()=>({changes:[{source:0,kind:"business",action:"add",target:-1}]});
    for(const text of ["Задай вопрос о профессии","Я врач"]){
        await f.invoke("ask",{nonce:randomUUID(),text,knowledge:f.voice.options.knowledge});
        await f.office.advisor.pending;
        await m.specialist.pending;
    }
    assert.ok(received>0);
    const items=(await f.invoke("personal",{operation:"read"})).items;
    assert.deepEqual(items.map(i=>i.text),["Я врач"]);
    assert.equal(f.starts().length,1);
});
