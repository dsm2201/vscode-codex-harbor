"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),os=require("node:os"),fs=require("node:fs");
const {randomUUID}=require("node:crypto");
const {Continuity,excerpt}=require("../lib/continuity");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function fixture(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-memory-")),key=randomUUID(),next=randomUUID(),turn=randomUUID();
    const cwd="D:\\Work\\One",calls=[],events=[],opt={};
    const thread=id=>({id,cwd,status:{type:"idle"},name:"Layout",model:"test"});
    const request=async(method,p)=>{
        calls.push({method,p});
        if(opt.failRead&&method==="thread/read"){opt.failRead--;throw Error("timeout");}
        if(method==="thread/read")return {thread:{...thread(p.threadId),cwd:opt.wrongFolder?"D:\\Other":cwd}};
        if(method==="thread/queue/list")return {data:opt.queued?[{}]:[]};
        if(method==="thread/turns/list"){
            if(p.threadId===key)return {data:[{id:opt.turn||turn,items:[{type:"agentMessage",text:"Решил использовать белый фон."}]}]};
            return {data:[{id:"summary",status:"completed",items:[
                {type:"userMessage",content:[{type:"text",text:calls.find(c=>c.method==="turn/start").p.input[0].text}]},
                {type:"agentMessage",text:"Отложена проверка экрана."}]}]};
        }
        if(method==="thread/start"){
            if(opt.lostStart)throw Error("dropped");
            return {thread:thread(opt.next||next)};
        }
        if(method==="turn/start"){
            if(opt.lostAck)throw Error("timeout");
            return {turn:{id:"summary",status:"completed"}};
        }
        return {};
    };
    const create=()=>new Continuity({dir,call:request,busy:()=>opt.busy,notify:(k,x)=>events.push(x),delay:12,wait:200});
    const c=create(),watch=a=>a.watch(thread(key));
    const emit=(method,p)=>c.event({method,params:{threadId:key,turnId:turn,...p}});
    const usage=n=>emit("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:n},modelContextWindow:100}});
    const finish=(status="completed")=>emit("turn/completed",{turn:{id:turn,status}});
    const count=m=>calls.filter(v=>v.method===m).length;
    watch(c);emit("turn/started",{turn:{id:turn}});
    emit("item/completed",{item:{type:"userMessage",content:[{type:"text",text:"Добавить экран\nпароль это частная строка"},{type:"image",url:"do-not-save"}]}});
    t.after(()=>{
        for(const row of c.rows.values()){clearTimeout(row.wake);clearTimeout(row.timer);}
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});
    });
    return {dir,key,next,turn,cwd,events,opt,calls,c,watch,create,emit,usage,finish,count};
}
function compact(f,after,order="before",id=randomUUID()){
    const item={id,type:"contextCompaction"};
    f.usage(95);f.emit("item/started",{item});
    if(order==="before")f.usage(after);
    f.emit("item/completed",{item});
    if(order==="after")f.usage(after);
    return item;
}
test("two high post-compaction readings create one verified summary even after 300 overlapping calls",async t=>{
    const f=fixture(t);
    compact(f,82);compact(f,80,"after");await sleep(25);assert.equal(f.calls.length,0);
    f.finish();await sleep(65);
    await Promise.all(Array.from({length:300},()=>f.c.move(f.key)));
    assert.equal(f.count("thread/start"),1);assert.equal(f.count("turn/start"),1);
    const start=f.calls.find(c=>c.method==="turn/start").p;
    assert.equal(start.threadId,f.next);assert.equal(start.cwd,f.cwd);
    assert.match(start.input[0].text,/белый фон/);assert.match(start.input[0].text,/Добавить экран/);
    assert.doesNotMatch(start.input[0].text,/частная строка|do-not-save/);
    const second=f.create();f.watch(second);assert.equal(f.events.at(-1).next,f.next);
    assert.equal(f.events.at(-1).state,"linked");
    assert.equal(f.count("turn/start"),1);
});
async function archiveFixture(t){
    const f=fixture(t),{c,key,next,cwd}=f;
    f.finish();await c.move(key,true);
    const {Owner}=require("../lib/deskHost");
    const owner=new Owner(()=>{},f.dir);
    owner.call=c.call;
    c.busy=owner.memory.busy;
    owner.memory=c;
    const viewer={ready:true,chats:new Set([key,next]),watched:new Set([key,next])};
    const bridge={ready:true,mobile:true};
    owner.clients.add(viewer);owner.clients.add(bridge);
    const archive=(params={})=>owner.archivePrevious(bridge,{threadId:key,next,cwd,...params});
    return {...f,owner,viewer,bridge,archive};
}
test("resuming the source in place re-arms transfer only for new work and preserves both claims",async t=>{
    const f=await archiveFixture(t);
    const {c,key,turn,next}=f;
    const before=c.rows.get(key),first=c.claim(before);
    const saved=fs.readFileSync(first,"utf8"),oldNext=fs.readFileSync(c.file(next),"utf8");
    before.high=true;before.contextPercent=86;c.store(before);
    const after=f.create();
    f.watch(after);
    assert.equal(f.events.at(-1).state,"linked");
    for(const id of [turn,undefined,"bad"]){
        after.event({method:"turn/started",params:{threadId:key,turn:{id}}});
        assert.equal(after.rows.get(key).next,next);
    }
    await sleep(30);assert.equal(f.count("turn/start"),1);
    const id=f.opt.turn=randomUUID(),successor=f.opt.next=randomUUID();
    const send=(method,p)=>after.event({method,params:{threadId:key,turnId:id,...p}});
    send("turn/started",{turn:{id}});
    const reopened=after.rows.get(key);
    assert.equal(reopened.next,undefined);assert.equal(reopened.lastCompleted,next);
    assert.equal(reopened.high,false);assert.equal(reopened.contextPercent,undefined);
    assert.equal(f.events.at(-1).next,null);assert.notEqual(after.claim(reopened),first);
    assert.equal(JSON.parse(fs.readFileSync(after.file(key))).turn,id);
    send("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:61},modelContextWindow:100}});
    assert.equal(reopened.high,false);
    send("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:85},modelContextWindow:100}});
    assert.equal(f.count("turn/start"),1);
    const source={emit:send,usage:n=>send("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:n},modelContextWindow:100}})};
    compact(source,82);compact(source,81);
    send("turn/completed",{turn:{id,status:"completed"}});
    await Promise.all([after.move(key),after.move(key)]);
    await sleep(35);
    assert.equal(f.count("thread/start"),2);assert.equal(f.count("turn/start"),2);
    assert.equal(f.events.at(-1).state,"ready");assert.equal(f.events.at(-1).next,successor);
    assert.equal(fs.readFileSync(first,"utf8"),saved);
    assert.equal(fs.readFileSync(c.file(next),"utf8"),oldNext);
    assert.equal(JSON.parse(fs.readFileSync(after.claim(reopened))).source,id);
    f.owner.memory=after;f.viewer.chats.add(successor);f.viewer.watched.add(successor);
    assert.equal((await f.archive()).archived,false);
    assert.equal((await f.archive({next:successor})).archived,true);
    assert.equal(f.count("thread/archive"),1);
});
test("a fresh turn invalidates the old archive receipt without inheriting the last high-water mark",async t=>{
    const f=await archiveFixture(t),row=f.c.rows.get(f.key);
    row.high=true;
    f.emit("turn/started",{turn:{id:randomUUID()}});
    assert.equal(f.c.recent.has(row),false);assert.equal((await f.archive()).archived,false);
    assert.equal(f.c.rows.get(f.key).high,false);
    await sleep(25);assert.equal(f.count("turn/start"),1);
});
test("a broken successor or missing claim never reopens an exclusive claim",async t=>{
    for(const remove of ["successor","claim"]){
        const f=await archiveFixture(t),row=f.c.rows.get(f.key);
        fs.unlinkSync(remove==="claim"?f.c.claim(row):f.c.file(f.next));
        f.emit("turn/started",{turn:{id:randomUUID()}});
        assert.equal(f.c.rows.get(f.key).next,f.next);assert.equal(f.count("turn/start"),1);
    }
});
test("only the newly verified, attached pair may archive once, even with concurrent callers",async t=>{
    const f=await archiveFixture(t);
    const results=await Promise.all([f.archive(),f.archive(),f.archive()]);
    assert.equal(results.filter(r=>r.archived).length,1);
    assert.deepEqual(f.calls.filter(r=>r.method==="thread/archive").map(r=>r.p),[{threadId:f.key}]);
    assert.equal((await f.archive()).archived,false);
    assert.equal(f.count("turn/start"),1);
});
test("a systemError source may retire only after the same terminal overflow is confirmed twice",async t=>{
    const f=await archiveFixture(t);
    const read=f.c.read.bind(f.c),history=f.c.history.bind(f.c);
    let target="idle",code="contextWindowExceeded",retry=false;
    f.c.read=async id=>({...await read(id),status:{type:id===f.key?"systemError":target}});
    f.c.history=id=>id===f.key?[{id:f.turn,status:"failed",error:{codexErrorInfo:code,willRetry:retry}}]:history(id);
    assert.equal((await f.archive()).archived,false);
    const d=f.c.rows.get(f.key);
    d.compaction.exhausted=true;
    code="usageLimitExceeded";assert.equal((await f.archive()).archived,false);
    code="contextWindowExceeded";retry=true;assert.equal((await f.archive()).archived,false);
    retry=false;target="systemError";assert.equal((await f.archive()).archived,false);
    target="idle";f.opt.queued=true;assert.equal((await f.archive()).archived,false);
    f.opt.queued=false;d.turn=randomUUID();assert.equal((await f.archive()).archived,false);
    assert.equal(f.count("thread/archive"),0);
    d.turn=f.turn;assert.equal((await f.archive()).archived,true);
    assert.equal(f.count("thread/archive"),1);
});
test("skip archive for changed history, queue, approval, wrong chat, detached viewer or old link",async t=>{
    const f=await archiveFixture(t);
    for(const params of [{next:randomUUID()},{threadId:randomUUID()},{cwd:"D:\\another"}])
        assert.equal((await f.archive(params)).archived,false);
    f.viewer.watched.delete(f.next);
    assert.equal((await f.archive()).archived,false);
    f.viewer.watched.add(f.next);
    f.owner.requests.set("approval",{key:f.key});
    assert.equal((await f.archive()).archived,false);
    f.owner.requests.clear();
    f.opt.queued=true;
    assert.equal((await f.archive()).archived,false);
    f.opt.queued=false;
    const history=f.c.history.bind(f.c);
    for(const changed of [f.key,f.next]){
        f.c.history=id=>id===changed?[{id:randomUUID(),status:"completed"}]:history(id);
        assert.equal((await f.archive()).archived,false);
    }
    f.c.history=history;
    const restarted=f.create();f.watch(restarted);f.owner.memory=restarted;
    assert.equal((await f.archive()).archived,false);
    assert.equal(f.count("thread/archive"),0);
});
test("uncertain archive is never sent twice",async t=>{
    const f=await archiveFixture(t);
    f.owner.call=async(m,p)=>{
        const result=await f.c.call(m,p);
        if(m==="thread/archive")throw Error("lost reply");
        return result;
    };
    await assert.rejects(f.archive(),/lost reply/);
    assert.equal((await f.archive()).archived,false);
    assert.equal(f.count("thread/archive"),1);
});
test("manual start, mismatched cwd, interrupted turn, queue and pending approvals",async t=>{
    const f=fixture(t);
    f.usage(79);f.finish();await sleep(35);assert.equal(f.calls.length,0);
    f.usage(100);f.finish("interrupted");await sleep(40);assert.equal(f.count("turn/start"),0);
    for(const issue of ["queued","busy","wrongFolder"]){
        f.opt[issue]=true;await f.c.move(f.key,true);f.opt[issue]=false;
        assert.equal(f.count("thread/start"),0);
    }
    await f.c.move(f.key,true);assert.equal(f.count("turn/start"),1);
});
test("successful compactions can keep freeing space indefinitely, stale and invalid samples ignored",async t=>{
    const f=fixture(t);
    f.usage(-1);f.usage(NaN);f.emit("thread/tokenUsage/updated",{turnId:"previous",tokenUsage:{last:{totalTokens:99},modelContextWindow:100}});
    assert.equal(f.c.rows.get(f.key).high,false);
    for(let i=0;i<40;i++)compact(f,10+i%6,i%2?"before":"after");
    f.usage(96);f.finish();await sleep(65);
    assert.equal(f.count("turn/start"),0);
    const c=f.c.rows.get(f.key).compaction;
    assert.equal(c.count,40);assert.equal(c.history.length,3);assert.equal(c.seen.length,32);
});
test("an ordinary high reading and an old high flag do not start a transfer on resume",async t=>{
    const f=fixture(t);
    f.usage(86);f.finish();await sleep(35);
    assert.equal(f.count("thread/start"),0);
    const d=f.c.rows.get(f.key);delete d.compaction;d.high=true;f.c.store(d);
    const restored=f.create();f.watch(restored);
    await sleep(40);assert.equal(restored.rows.get(f.key).high,false);
    assert.equal(f.count("thread/start"),0);
});
test("restart preserves a weak compaction and waits for a new one in another turn",async t=>{
    const f=fixture(t);
    compact(f,80);f.finish();await sleep(35);
    assert.equal(f.count("thread/start"),0);
    const restored=f.create();f.watch(restored);
    const d=restored.rows.get(f.key),turn=f.opt.turn=randomUUID();
    const emit=(method,p)=>restored.event({method,params:{threadId:f.key,turnId:turn,...p}});
    emit("turn/started",{turn:{id:turn}});
    const usage=n=>emit("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:n},modelContextWindow:100}});
    usage(97);assert.equal(d.compaction.count,1);
    compact({emit,usage},82,"after");assert.equal(d.compaction.count,2);
    assert.equal(f.count("thread/start"),0);
    emit("turn/completed",{turn:{id:turn,status:"completed"}});
    await sleep(65);assert.equal(f.count("thread/start"),1);
});
test("new and deprecated notices deduplicate, an incomplete or failed operation is not counted",async t=>{
    const f=fixture(t),d=f.c.rows.get(f.key);
    const item=compact(f,20);f.emit("thread/compacted",{});f.emit("item/completed",{item});
    assert.equal(d.compaction.count,1);
    const two={id:randomUUID(),type:"contextCompaction"};
    f.usage(96);f.emit("item/started",{item:two});f.emit("thread/compacted",{});f.emit("item/completed",{item:two});f.usage(13);
    assert.equal(d.compaction.count,2);
    assert.equal(d.compaction.history[0].after,13);
    const bad={id:randomUUID(),type:"contextCompaction"};
    f.emit("item/started",{item:bad});f.emit("item/completed",{item:{...bad,status:"failed"}});
    f.emit("item/started",{item:{...bad,id:randomUUID()}});f.finish();await sleep(35);
    assert.equal(d.compaction.count,2);assert.equal(f.count("thread/start"),0);
});
test("a useful compaction, missing data, changed model window or a later correction resets the streak",async t=>{
    for(const mode of ["useful","missing","window","lower","interrupted","queued","higher threshold"]){
        const f=fixture(t);
        if(mode==="higher threshold")f.c.watch({id:f.key,cwd:f.cwd},90);
        compact(f,82);
        if(mode==="useful")compact(f,14);
        if(mode==="missing")compact(f,null,"missing");
        if(mode==="window")f.emit("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:190},modelContextWindow:200}});
        compact(f,83);
        if(mode==="lower")f.usage(11);
        if(mode==="queued")f.opt.queued=true;
        f.finish(mode==="interrupted"?"interrupted":"completed");
        await sleep(40);assert.equal(f.count("thread/start"),0,mode);
    }
});
test("replayed usage during compaction cannot trigger, distinct token counts with the same percent can",async t=>{
    for(const delta of [0,1]){
        const f=fixture(t);
        const sample=totalTokens=>f.emit("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens},modelContextWindow:10000}});
        for(let i=0;i<2;i++){
            const item={id:randomUUID(),type:"contextCompaction"};
            sample(8950);f.emit("item/started",{item});
            sample(8950);
            if(i===0)sample(8950-delta);
            f.emit("item/completed",{item});
            if(i===1)sample(8950-delta);
        }
        f.finish();await sleep(65);
        assert.equal(f.count("thread/start"),delta);
        assert.equal(f.c.rows.get(f.key).compaction.history[0].after,delta?89:undefined);
    }
});
test("only terminal context exhaustion overrides normal results, including limit-only mode",async t=>{
    for(const [status,code,retry,wanted] of [["failed","contextWindowExceeded",false,1],["failed","contextWindowExceeded",true,0],
        ["interrupted","contextWindowExceeded",false,0],["failed","usageLimitExceeded",false,0],["completed",null,false,0]]){
        const f=fixture(t);
        f.c.watch({id:f.key,cwd:f.cwd},100);
        f.emit("error",{willRetry:true,error:{codexErrorInfo:"contextWindowExceeded"}});
        compact(f,85);compact(f,90);
        f.emit("turn/completed",{turn:{id:f.turn,status,error:{codexErrorInfo:code,willRetry:retry}}});
        await sleep(65);
        assert.equal(f.count("turn/start"),wanted,status+":"+code);
    }
});
test("an effective late sample cancels a scheduled transfer",async t=>{
    const f=fixture(t);compact(f,82);compact(f,80);f.finish();f.usage(12);
    await sleep(65);assert.equal(f.count("thread/start"),0);
});
test("lost turn/start response, verify existing receipt from history after restart without a new submission",async t=>{
    const f=fixture(t);f.opt.lostAck=true;f.finish();await f.c.move(f.key,true);
    assert.equal(f.events.at(-1).state,"uncertain");
    f.watch(f.create());await sleep(40);
    assert.equal(f.events.at(-1).next,f.next);assert.equal(f.count("turn/start"),1);
});
test("lost thread/start response and duplicate workers never create a second chat",async t=>{
    const f=fixture(t);f.opt.lostStart=true;f.finish();
    const other=f.create();f.watch(other);
    await Promise.all([f.c.move(f.key,true),other.move(f.key,true)]);
    const third=f.create();f.watch(third);await sleep(20);
    assert.equal(f.count("thread/start"),1);assert.equal(f.count("turn/start"),0);
});
test("two failed reads are retried, a write is never retried",async t=>{
    const f=fixture(t);f.opt.failRead=2;f.finish();await f.c.move(f.key,true);
    assert.ok(f.count("thread/read")>=4);assert.equal(f.count("turn/start"),1);
});
test("local early checkpoint records file, exit code and unfinished step without command output",async t=>{
    const f=fixture(t);
    f.emit("item/completed",{item:{type:"fileChange",status:"completed",changes:[{path:"d:\\a\\editor.js"}]}});
    f.emit("item/completed",{item:{type:"commandExecution",command:"npm test --sensitive-args",exitCode:1,aggregatedOutput:"never-record-this"}});
    f.emit("item/started",{item:{type:"commandExecution"}});
    await sleep(650);
    const text=fs.readFileSync(path.join(f.dir,f.key,"CURRENT.md"),"utf8");
    assert.match(text,/editor\.js/);assert.match(text,/код 1/);assert.match(text,/незавершённой/);
    assert.doesNotMatch(text,/never-record-this|sensitive-args|частная строка/);
    assert.equal(excerpt("secret=hello"),"");
});
test("nested SSH handles pipes without changing desktop or custom-key transport",()=>{
    const {pipeSSH,sshExe}=require("../lib/transport");
    const env={SSH_CONNECTION:"nested",ProgramFiles:"C:\\Program Files"};
    assert.equal(pipeSSH({},env,()=>true),path.join(env.ProgramFiles,"Git","usr","bin","ssh.exe"));
    assert.equal(pipeSSH({},env,()=>false),sshExe);
    assert.equal(pipeSSH({serverKey:true},env,()=>true),sshExe);
    assert.equal(pipeSSH({},{...env,SSH_CONNECTION:""},()=>true),sshExe);
    assert.equal(pipeSSH({},{...env,HOME:"other"},()=>true),sshExe);
});
test("disable monitoring clears the outstanding timer",async t=>{
    const f=fixture(t);compact(f,81);compact(f,83);f.finish();f.c.watch({id:f.key,cwd:f.cwd},0);await sleep(30);
    assert.equal(f.count("thread/start"),0);
});

test("project context hint survives the read-only summary and does not send an extra turn",async t=>{
    const f=fixture(t);
    let inherited;
    f.c.projects={inherit:(k,t)=>{inherited=[k,t.id]},context:cwd=>({cwd,skill:"sample",context:".ai/PROJECT_CONTEXT.md"})};
    compact(f,80);compact(f,81);f.finish();await f.c.move(f.key);
    const turns=f.calls.filter(c=>c.method==="turn/start");
    assert.equal(turns.length,1);
    assert.equal(turns[0].p.sandboxPolicy.type,"readOnly");
    assert.deepEqual(inherited,[f.key,f.next]);
    assert.match(turns[0].p.input[0].text,/"skill":"sample"/);
    assert.match(turns[0].p.input[0].text,/\.ai\/PROJECT_CONTEXT.md/);
    assert.equal(f.c.rows.get(f.key).next,f.next);
});
