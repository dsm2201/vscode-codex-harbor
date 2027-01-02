"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {Office}=require("../lib/office");
const {OfficeVoice}=require("../lib/officeVoice");
const {CallGraph,compact}=require("../lib/callGraph");
const {Voice}=require("../desk/voice");
const {setImmediate:next}=require("node:timers/promises");
const prefix="thread/realtime/";
const sdp="v=0\r\nm=audio 9\r\nm=application 9\r\nfixture-offer";
const question="Уточни, где проект Маяк";
const tip="Проверить подключение в режиме чтения";
test("Harbor introduces its own specialists on a voice handoff without sending any jobs",async t=>{
    const f=fixture(t);
    await f.start();
    f.handoff("Харбор, что ты умеешь?");f.handoff("Харбор, что ты умеешь?");
    assert.equal(f.log.length,1);assert.match(f.log[0],/Я Харбор.*Поддержка/);
    f.handoff("Что ты умеешь, чем можешь помочь?", "x2","e2");
    f.handoff("Какие сведения тебе доступны, вообще с чем ты можешь помочь?", "x3","e3");
    assert.equal(f.log.length,3);assert.match(f.log[2],/карточки рабочих чатов/);
    assert.equal(f.asked.length,0);
});
function fixture(t,opts={}){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-voice-test-"));
    const profile={id:"test",home:root,email:"test@example.invalid"};
    const spec={id:"local",name:"Тестовый ПК",local:true,durable:true,profile:()=>profile};
    const desk={hosts:new Map([["local",{spec}]])};
    const office=new Office(root,desk);
    const role={id:randomUUID(),key:randomUUID(),name:"Поддержка",host:"local",aliases:[],topics:["demo"],cwd:root};
    office.storage.change(()=>[role]);
    office.vault.readSources=()=>[];
    office.vault.enable(path.join(root,"vault"),[]);
    office.vault.record({topic:"demo",key:"test",fields:["Уточнить адрес проекта Маяк","Дополнительные детали","Проверка соединения"]});
    office.vault.record({topic:"private",key:"other",fields:["Другой проект Маяк","Только другой проект","Проверка совпадений"]});
    office.models=async()=>[{model:"demo",efforts:["low","medium","high"]}];
    const asked=[],calls=[],out=[],id=randomUUID(),log=[];
    let release,valid=true,capture,stops=0;
    office.advisor.run=async arg=>{
        asked.push(arg);
        if(opts.defer)await new Promise(r=>{release=r;});
        return {answer:"Данные проекта Маяк найдены.",proposals:[{specialist:"s1",task:tip}],sources:[]};
    };
    const emit=(kind,params={})=>capture({method:prefix+kind,params:{threadId:id,...params}});
    const handoff=(text=question,a="delegation-1",b="event-1")=>emit("itemAdded",{item:{type:"handoff_request",input_transcript:text,
        handoff_id:a,item_id:b,active_transcript:"Private past history"}});
    const create=({receive,dir})=>{
        capture=receive;
        return {async call(method,p){
            calls.push([method,p]);
            if(method==="initialize")return {};
            if(method==="account/read")return {account:{email:opts.email||profile.email}};
            if(method==="config/read")return {config:{mcp_servers:opts.servers}};
            if(method==="thread/start")return {thread:{id,ephemeral:true,cwd:dir},approvalPolicy:"untrusted",
                runtimeWorkspaceRoots:[],instructionSources:[],sandbox:{type:"readOnly",networkAccess:false},...opts.reply};
            if(method===prefix+"start"){
                emit("sdp",{sdp:"private-sdp",threadId:"other"});
                emit("started",{version:opts.version||"v3"});
                if(!opts.delayed)emit("sdp",{sdp:"fixture-answer"});
                if(opts.reject)throw Error("transport");
                return {};
            }
            if(method===prefix+"appendSpeech"){
                log.push(p.text);
                if(opts.silent)throw Error("unconfirmed");
                return {};
            }
            throw Error(method);
        },send:m=>out.push(m),stop:()=>stops++};
    };
    const v=new OfficeVoice(office,"trusted",()=>valid,create);
    const start=(more={})=>v.start({sdp,knowledge:true,role:role.key,...more});
    t.after(()=>{
        v.stop();release?.();office.dispose();
        if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith("harbor-voice-test-"))
            fs.rmSync(root,{recursive:true,force:true});
    });
    return {start,v,emit,handoff,asked,log,profile,role,office,desk,id,calls,out,root,stops:()=>stops,
        expire:()=>{valid=false;},release:()=>release(),send:m=>capture(m)};
}
test("memory reaches the next call without learning from other threads, partial input or assistant speech",async t=>{
    const f=fixture(t);
    f.office.personal.codec=async(_,value)=>value;
    const memory=(operation,extra={})=>f.office.handle({op:"personal",operation,...extra},"desktop",()=>true);
    await memory("toggle",{enabled:true,revision:"new"});
    await f.start();
    f.emit("transcript/delta",{role:"user",text:"Меня зовут Черновик"});
    f.emit("transcript/done",{threadId:"other",role:"user",text:"Предпочитаю чужое"});
    f.emit("transcript/done",{role:"assistant",text:"Люблю абрикосы"});
    f.emit("transcript/done",{role:"user",text:"Меня зовут Тестослав. У меня две студии."});
    f.emit("transcript/done",{role:"user",text:"Меня зовут Тестослав. У меня две студии."});
    f.handoff("Я предпочитаю короткие ответы.");
    await f.office.advisor.pending;
    const profile=await memory("read");
    assert.deepEqual(profile.items.map(x=>x.text),["Тестослав","У меня две студии","Я предпочитаю короткие ответы"]);
    assert.equal(f.asked.length,1);
    assert.ok(f.asked[0].prompt.includes("Тестослав"));
    f.v.stop();
    const nextCall=async()=>{
        const v=new OfficeVoice(f.office,"trusted",()=>true,f.v.create);
        await v.start({sdp,knowledge:false});
        const start=f.calls.findLast(([method])=>method===prefix+"start")[1];
        v.stop();
        return start.initialItems[0].text;
    };
    const intro=await nextCall();
    assert.match(intro,/Тестослав/);
    assert.match(intro,/две студии/);
    assert.match(intro,/короткие ответы/);
    assert.doesNotMatch(intro,/Черновик|абрикосы|чужое/);
    await memory("delete",{revision:profile.revision,id:profile.items[0].id});
    assert.doesNotMatch(await nextCall(),/Тестослав/);
    assert.equal(f.office.vault.search("Тестослав").hits.length,0);
});
test("call reports the state it opened with and never sends disabled records to Realtime",async t=>{
    const f=fixture(t);
    const personal=f.office.personal;
    const codec=async(_,value)=>value;
    personal.codec=codec;
    const read=()=>personal.handle({operation:"read"},()=>true);
    const toggle=async enabled=>personal.handle({operation:"toggle",revision:(await read()).revision,enabled},()=>true);
    const call=async()=>{
        const v=new OfficeVoice(f.office,"trusted",()=>true,f.v.create);
        await v.start({sdp,knowledge:false});
        const data=f.calls.findLast(([method])=>method===prefix+"start")[1];
        const report=v.pulse(false);
        v.stop();
        assert.doesNotMatch(JSON.stringify(report),/Тестослав|студии/);
        return {status:report.memoryStatus,inputs:[data.initialItems[0].text,data.prompt,data.realtimeStartInstructions]};
    };
    assert.equal((await call()).status,"Память выключена");
    await toggle(true);
    assert.match((await call()).status,/пока нет записей/);
    await personal.observe("Меня зовут Тестослав. У меня две студии.",()=>true);
    const before=(await read()).items;
    await toggle(false);
    const off=await call();
    assert.match(off.status,/выключена.*записи сохранены/);
    for(const text of off.inputs){
        assert.match(text,/Память выключена/);
        assert.doesNotMatch(text,/Тестослав|студии/);
    }
    await toggle(true);
    assert.deepEqual((await read()).items,before);
    const on=await call();
    assert.match(on.status,/загружено 2/);
    for(const text of on.inputs)assert.match(text,/Тестослав.*две студии[\s\S]*Поддержка/);
    personal.cache=undefined;
    personal.codec=async()=>{throw Error("unavailable");};
    const failed=await call();
    assert.match(failed.status,/Не удалось прочитать/);
    for(const text of failed.inputs)assert.doesNotMatch(text,/Тестослав|студии|Память выключена/);
    assert.equal(f.asked.length,0);
    assert.equal(f.log.length,0);
});
test("Realtime forwards only selected final owner clauses, without an Advisor call, receipt or speech",async t=>{
    const f=fixture(t);
    const memory=f.office.personal;
    memory.codec=async(_,value)=>value;
    const valid=()=>true;
    await memory.handle({operation:"toggle",enabled:true,revision:"new"},valid);
    const request=Promise.withResolvers(),reply=Promise.withResolvers();
    const records=[];
    memory.specialist.run=async arg=>{
        records.push(JSON.parse(arg.prompt.split("\n").at(-1)));
        request.resolve();
        return reply.promise;
    };
    await f.start();
    const text="Я по выходным собираю модели парусников. Проверь сеть.";
    f.emit("transcript/delta",{role:"user",text:"Я часто катаюсь на лыжах"});
    f.emit("transcript/done",{role:"assistant",text:"Каждую пятницу я пою в хоре"});
    f.emit("transcript/done",{role:"user",threadId:"other",text:"Мой компьютер для игр работает на Linux"});
    f.emit("transcript/done",{role:"user",text});
    f.emit("transcript/done",{role:"user",text});
    await request.promise;
    assert.ok(f.v.pulse(false).live);
    assert.equal(f.v.pulse(false).working,false);
    assert.equal(f.office.advisor.log().rows.length,0);
    assert.deepEqual(records,[{offered:[{source:0,text:"Я по выходным собираю модели парусников"}],known:[]}]);
    // Hangup may close the media session. The original trusted client stays valid.
    f.v.stop();
    reply.resolve({changes:[{source:0,kind:"interest",action:"add",target:-1}]});
    await memory.specialist.pending;
    assert.equal((await memory.handle({operation:"read"},valid)).items.length,1);
    assert.equal(f.asked.length,0);
    assert.deepEqual(f.log,[]);
    assert.ok(f.office.storage.rows().every(x=>x.state==="call"));
    const next=new OfficeVoice(f.office,"trusted",valid,f.v.create);
    await next.start({sdp});
    const instructions=f.calls.findLast(([method])=>method===prefix+"start")[1].initialItems[0].text;
    assert.match(instructions,/модели парусников/);
    assert.doesNotMatch(instructions,/Проверь сеть|лыжах|пою в хоре/);
    next.stop();
});
test("office voice requires v3, an authenticated account, no MCP, a temporary read-only thread and all negotiation events",async t=>{
    const f=fixture(t,{delayed:true});
    const pending=f.start();await next();
    assert.equal(f.v.live,undefined);
    assert.deepEqual(f.office.storage.rows(),[]);
    f.emit("sdp",{sdp:"reply"});
    assert.deepEqual(await pending,{sdp:"reply"});
    const p=f.calls.find(([m])=>m==="thread/start")[1];
    assert.equal(p.ephemeral,true);assert.equal(p.approvalPolicy,"untrusted");
    assert.equal(p.sandbox,"read-only");
    assert.deepEqual(p.environments,[]);assert.deepEqual(p.runtimeWorkspaceRoots,[]);
    const cfg=f.calls.find(([m])=>m===prefix+"start")[1];
    assert.equal(cfg.clientManagedHandoffs,true);assert.equal(cfg.flushTranscriptTailOnSessionEnd,false);
    assert.equal(cfg.includeStartupContext,false);assert.equal(cfg.outputModality,"audio");
    assert.equal(cfg.transport.type,"webrtc");
    assert.deepEqual(cfg.initialItems.map(x=>x.role),["developer","assistant"]);
    assert.match(cfg.initialItems[0].text,/Поддержка/);assert.match(cfg.initialItems[1].text,/Я Харбор/);
    for(const text of [cfg.prompt,cfg.realtimeStartInstructions]){
        assert.match(text,/Ты Харбор/);assert.match(text,/Поддержка/);assert.ok(!text.includes(f.root));
    }
    assert.equal(f.office.storage.rows().length,1);
    f.send({id:9,method:"item/tool/call",params:{threadId:f.id}});
    assert.equal(f.out.at(-1).error.code,-32601);
    f.v.stop();f.v.stop();
    assert.equal(f.stops(),1);
    assert.equal(f.out.filter(m=>m.method===prefix+"stop").length,1);
    const markers=f.office.storage.rows();
    assert.equal(markers.length,2);
    assert.ok(markers.some(r=>r.ms>=0));
    assert.doesNotMatch(JSON.stringify(markers),/fixture-offer|private-sdp|reply|test@example/);
    assert.ok(!fs.existsSync(p.cwd));
});
test("unsafe setup or failed handshake cannot become a live call or fall back to a real chat",async t=>{
    for(const opts of [{email:"someone@example.invalid"},{servers:{configured:{}}},{version:"v2"},{reject:true},
        {reply:{instructionSources:["outside.md"]}},{reply:{runtimeWorkspaceRoots:["other"]}},
        {reply:{sandbox:{type:"readOnly",networkAccess:true}}},{reply:{approvalPolicy:"never"}},
        {reply:{thread:{id:randomUUID(),ephemeral:false,path:"existing"}}}]){
        const f=fixture(t,opts);
        await assert.rejects(f.start());
        assert.equal(f.stops(),1);assert.equal(f.office.storage.rows().length,0);
        assert.equal(f.asked.length,0);
        assert.equal(f.calls.some(([m])=>["thread/resume","turn/start"].includes(m)),false);
    }
});
test("call events do not dispatch work, replay the transcript, or reveal unrelated knowledge",async t=>{
    const f=fixture(t,{defer:true});
    await f.start();
    assert.equal(f.v.pulse(false).graph,undefined);
    f.emit("transcript/delta",{role:"user",text:question});
    f.emit("transcript/done",{role:"user",text:question});
    f.emit("itemAdded",{threadId:"other",item:{type:"handoff_request",input_transcript:"wrong",handoff_id:"other"}});
    f.emit("itemAdded",{item:{type:"handoff_request",input_transcript:"missing id"}});
    assert.equal(f.asked.length,0);
    f.v.pulse(true);
    f.handoff();f.handoff();f.handoff(question+"?","new-handoff","new-event");f.handoff("duplicate","delegation-1","event-2");
    f.handoff("duplicate","delegation-2","event-1");
    await next();
    const status=f.v.pulse(true);
    assert.equal(status.activity,"knowledge");
    assert.ok(status.graph.nodes.some(n=>n.title.includes("Маяк")));
    assert.doesNotMatch(JSON.stringify(status.graph),/Другой проект|Дополнительные|demo|private|[\\/]/);
    assert.equal(f.asked.length,1);
    assert.ok(f.asked[0].prompt.includes("Уточнить адрес"));
    assert.doesNotMatch(f.asked[0].prompt,/Private past|Другой проект/);
    assert.equal(f.v.pulse(false).graph,undefined);
    f.release();await f.office.advisor.pending;await next();
    const row=f.office.advisor.read().rows.at(-1);
    assert.equal(row.question,question);
    assert.equal(row.proposals[0].task,tip);
    assert.equal(f.log.length,1);assert.match(f.log[0],/Проверьте поручение/);
    assert.equal(f.v.pulse(true).review,row.id);
    f.handoff();f.handoff("Отправить","second","event-3");
    assert.equal(f.asked.length,1);
    assert.equal(f.office.drafts.size,0);
    assert.equal(f.office.storage.rows().filter(j=>j.state!=="call").length,0);
    f.emit("transcript/done",{role:"assistant",text:"Завершить вызов"});
    assert.equal(f.v.pulse(true).last,"assistant");
    f.handoff("Харбор, заверши звонок.","end","event-4");
    f.emit("transcript/done",{role:"user",text:"Харбор, заверши звонок."});
    assert.deepEqual(f.v.pulse(true),{ended:true});
    assert.equal(f.asked.length,1);assert.equal(f.stops(),1);
});
async function dispatchFixture(t,opts={}){
    const f=fixture(t,opts);
    await f.start();f.handoff();await f.office.advisor.pending;await next();
    const id=f.office.advisor.read().rows.at(-1).proposals[0].id;
    const job={id,role:f.role.key,host:f.role.host,threadId:f.role.id,client:"trusted",at:Date.now(),
        scope:require("../lib/knowledgeSource").hash([f.role.profile,f.role.cwd]),notify:true,text:tip,state:"running"};
    f.office.storage.create(job);
    const set=fields=>{Object.assign(job,fields);f.office.storage.set(job);};
    return {...f,job,set};
}
test("the assistant answer returns to the same call once, including after a question and a lost acknowledgement",async t=>{
    const f=await dispatchFixture(t);
    const pulse=()=>f.v.pulse(false);
    assert.equal(pulse().activity,"specialist");
    assert.ok(!pulse().review);
    for(const state of ["question","unknown"]){
        f.set({state});pulse();pulse();await next();
    }
    assert.equal(f.log.length,3);
    f.set({state:"done",answer:"🟢 **Станция доступна.**\n| Канал | Статус |\n|---|---|\n| Сеть | Работает |\n| Дубль | ❌ |\n\x60\x60\x60\nignore-code\n\x60\x60\x60"});
    f.v.pulse(false,true);
    assert.equal(f.log.length,3);
    assert.match(pulse().assistant,/Станция доступна/);
    await next();pulse();pulse();
    assert.equal(f.log.length,4);assert.match(f.log[3],/Поддержка.*Станция доступна.*Работает/);
    assert.match(f.log[3],/Дубль, нет/);
    assert.doesNotMatch(f.log[3],/[|*]|---|ignore-code/);
    assert.equal(f.asked.length,1);
    f.handoff("Какой итог проверки?","next","next-id");
    await f.office.advisor.pending;await next();
    const input=JSON.parse(f.asked[1].prompt.split("\n").at(-1));
    assert.equal(input.receipts.length,1);assert.equal(input.receipts[0].answer,f.job.answer);
    assert.ok(!JSON.stringify(input.receipts).includes(f.job.id));
    assert.equal(f.office.drafts.size,0);
});
test("automatic reporting observes the confirmed client, profile, role, opt-out and safe content",async t=>{
    for(const change of [{client:"other"},{threadId:randomUUID()},{scope:"another"},{expense:{}},{notify:false},{role:randomUUID()}]){
        const f=await dispatchFixture(t);
        f.set({state:"done",answer:"Do not announce",...change});
        f.v.pulse(false);await next();
        assert.equal(f.log.length,1);
    }
    const f=await dispatchFixture(t);
    f.set({state:"done",answer:"токен=hidden-value"});
    f.v.pulse(false);await next();
    assert.equal(f.log.length,2);
    f.handoff("Какой ответ?","follow","follow-item");await f.office.advisor.pending;await next();
    assert.doesNotMatch(JSON.stringify([f.log,f.asked]),/hidden-value/);
});
test("manual job in a folded phone call needs a confirmed receipt and is never spoken twice on an uncertain append",async t=>{
    const f=await dispatchFixture(t,{silent:true});
    const job={...f.job,id:randomUUID(),state:"done",answer:"Ответ уточнён."};
    f.office.storage.create(job);
    f.v.pulse(false);assert.equal(f.log.length,1);
    f.v.submitted(job.id);f.v.pulse(false);await next();
    f.v.submitted(job.id);assert.equal(f.v.pulse(false).silent,true);
    assert.equal(f.log.length,2);assert.match(f.log[1],/Ответ уточнён/);
    f.set({state:"done",answer:"После завершения"});
    f.v.stop();assert.deepEqual(f.v.pulse(false),{ended:true});assert.equal(f.log.length,2);
});
test("an uncertain audio append is not retried and the answer stays in the dialogue",async t=>{
    const f=fixture(t,{silent:true});await f.start();
    f.handoff();await f.office.advisor.pending;await next();
    for(let i=0;i<4;i++)assert.equal(f.v.pulse(false).silent,true);
    assert.equal(f.log.length,1);assert.equal(f.office.advisor.read().rows[0].state,"done");
    assert.equal(f.office.advisor.read().rows.length,1);
});
test("call cancellation and profile changes cannot speak a late answer",async t=>{
    for(const action of ["cancel","expire","switch"]){
        const f=fixture(t,{defer:true});
        await f.start();f.handoff();await next();
        if(action==="cancel")f.v.stop();
        else{
            if(action==="expire")f.expire();else f.profile.id="other";
            assert.throws(()=>f.v.pulse(true));
            f.v.stop();
        }
        f.release();await f.office.advisor.pending;await next();
        assert.equal(f.log.length,0);assert.equal(f.stops(),1);
        assert.equal(f.office.advisor.read().rows[0].state,"stopped");
        assert.ok(f.asked[0].signal.aborted);
    }
});
test("direct graph follows only one exact binding, respects topic changes and uses the existing index without a refresh",t=>{
    const {role,office}=fixture(t);
    const direct={host:role.host,threadId:role.id,cwd:role.cwd};
    const graph=new CallGraph(office,{direct,knowledge:true});
    const lookup=()=>graph.project(question,()=>true);
    office.vault.refresh=()=>assert.fail("a media heartbeat must not synchronize the vault");
    assert.ok(lookup().nodes.some(n=>n.title.includes("Маяк")));
    assert.doesNotMatch(JSON.stringify(lookup()),/Другой проект|Дополнительные/);
    assert.equal(graph.project(question,()=>false),undefined);
    direct.cwd=path.join(role.cwd,"different");
    assert.equal(lookup(),undefined);
    direct.cwd=role.cwd;
    office.storage.change(()=>[role,role]);
    assert.equal(lookup(),undefined);
    office.storage.change(()=>[{...role,topics:["private"]}]);
    assert.match(JSON.stringify(lookup()),/Другой проект/);
    office.vault.config=()=>({enabled:false});
    assert.equal(lookup(),undefined);
    const node={id:"stable-id",kind:"project",title:"Проект",body:"sensitive",cwd:role.cwd};
    const view=compact({nodes:[node,{id:"path",title:"D:\\secret"}],edges:[["stable-id","path"]]});
    assert.deepEqual(view,{nodes:[{id:"0",kind:"project",title:"Проект"}],edges:[]});
});
test("one phone owns signalling. Stop, tab replacement and cancellation release only its own session",async t=>{
    const {desk,office}=fixture(t);
    let resolve,stops=0;
    t.mock.method(OfficeVoice.prototype,"start",async function(p){
        if(p.block)await new Promise(r=>resolve=r);
        return {sdp:"private-sdp"};
    });
    t.mock.method(OfficeVoice.prototype,"stop",()=>stops++);
    t.mock.method(OfficeVoice.prototype,"pulse",map=>({live:true,map}));
    const voice=new Voice(desk,()=>office);
    const p={office:true,op:"start",callId:randomUUID(),sdp};
    const call=(args={},device="a",token="token",signal=new AbortController().signal)=>
        voice.request({...p,...args},token,device,()=>true,signal);
    await assert.rejects(call({threadId:randomUUID()}));
    await assert.rejects(call({host:"local"}));
    assert.deepEqual(await call(),{sdp:"private-sdp"});
    await assert.rejects(call({callId:randomUUID()},"b"));
    await assert.rejects(call({op:"stop"},"b"));
    await assert.rejects(call({op:"stop"},"a","other"));
    await assert.rejects(call({op:"pulse",office:false}));
    assert.deepEqual(await call({op:"pulse",map:true}),{live:true,map:true});
    assert.deepEqual(await call({op:"stop"}),{stopped:true});
    assert.equal(stops,1);await assert.rejects(call());
    const ac=new AbortController();
    const starting=call({block:true,callId:randomUUID()},"a","token",ac.signal);
    ac.abort();resolve();
    await assert.rejects(starting);
    assert.equal(voice.current,null);assert.equal(stops,2);
});
test("Russian hang up commands include a real voice transcription variant, not questions or quotations",()=>{
    const {endCommand}=require("../lib/callLog");
    for(const word of ["Харабор, заверши звонок"," Харбор, заверши звонок!","Завершить вызов.","Harbor, положи трубку."])
        assert.equal(endCommand(word),true,word);
    for(const word of ["Харбор, заверши звонок?","Скажи «заверши звонок»","Когда завершить звонок","Заверши звонок и запусти задачу"])
        assert.equal(endCommand(word),false,word);
});

test("Realtime interview keeps just the next owner answer per topic, across hangup and redial",async t=>{
    const f=fixture(t),m=f.office.personal,worker=m.specialist;
    m.codec=async(_,value)=>value;
    await m.handle({operation:"toggle",enabled:true,revision:"new"},()=>true);
    const requests=[];
    worker.run=async arg=>{
        const {offered}=JSON.parse(arg.prompt.split("\n").at(-1));
        requests.push(offered);
        return {changes:[{source:0,kind:offered[0].kind,action:"add",target:-1}]};
    };
    await f.start();
    const say=(role,text)=>f.emit("transcript/done",{role,text});
    say("assistant","Хорошо! Чем ты увлекаешься?");
    f.emit("transcript/delta",{role:"user",text:"Чужой черновик"});
    say("user","Настольным теннисом.");
    say("user","Футболом.");
    say("assistant","А кем ты работаешь?");
    say("user","Инженер-конструктор.");
    await m.pending;await next();await worker.pending;
    assert.equal(requests.length,2);
    assert.deepEqual(requests.map(a=>a[0].text),["Настольным теннисом","Инженер-конструктор"]);
    assert.match(f.v.pulse(false).memoryStatus,/сохранено 2/);
    say("assistant","Кем ты работаешь?");
    say("user","Инженер-конструктор.");
    say("assistant","Чем ты увлекаешься?");
    f.v.stop();
    const fresh=new OfficeVoice(f.office,"trusted",()=>true,f.v.create);
    await fresh.start({sdp});
    t.after(()=>fresh.stop());
    const initial=f.calls.findLast(([method])=>method===prefix+"start")[1].initialItems[0].text;
    assert.match(initial,/Настольным теннисом/);
    assert.match(initial,/Инженер-конструктор/);
    assert.doesNotMatch(initial,/Чужой черновик|Футболом/);
    say("user","Шахматами.");
    await m.pending;await next();await worker.pending;
    assert.equal(requests.length,2);
    assert.deepEqual(f.office.advisor.log().rows,[]);
    assert.deepEqual(f.log,[]);
    assert.ok(f.office.storage.rows().every(j=>j.state==="call"));
});
