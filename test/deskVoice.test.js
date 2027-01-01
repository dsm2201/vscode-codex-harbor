"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {Owner}=require("../lib/deskHost");
const {free}=require("../lib/ownerUpgrade");
const prefix="thread/realtime/";
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(){
    const wire=[],key=randomUUID(),id=randomUUID(),sdp="v=0\r\nm=audio 9\r\nm=application 9";
    const o=new Owner(m=>wire.push(m));
    o.init={};o.started=true;
    o.runtime={switching:false,broken:false,current:{dead:false},queue:[],closed:false};
    o.metadata.set(key,{cwd:process.cwd()});
    function client(mobile=true){
        const s={writable:true,log:[],write(line){this.log.push(JSON.parse(line));}};
        o.join(s);s.ready=true;s.mobile=mobile;o.link(s,key);return s;
    }
    const a=client(),b=client(),ide=client(false);
    const rpc=(s,op,overrides={})=>{
        const rid=randomUUID();
        o.fromClient(s,{method:"handoff/voice",id:rid,params:{callId:id,threadId:key,op,sdp,cwd:process.cwd(),...overrides}});
        return ()=>s.log.find(m=>m.id===rid)?.result;
    };
    const emit=(kind,params={})=>o.fromCodex({method:prefix+kind,params:{threadId:key,...params}});
    const ack=(method,error)=>o.fromCodex({id:wire.findLast(m=>m.method===prefix+method).id,result:{},error});
    async function ready(){
        const result=rpc(a,"start");
        emit("started",{version:"v3"});ack("start");await tick();
        assert.equal(result(),undefined);
        emit("sdp",{sdp:"private-answer"});await tick();
        assert.equal(result().sdp,"private-answer");
    }
    return {wire,key,id,o,a,b,ide,rpc,emit,ack,ready};
}
test("hang up only on an entire final user command, never replay a turn",async()=>{
    const {ready,emit,rpc,wire,o,a,key}=fixture();
    await ready();
    emit("transcript/done",{role:"assistant",text:"Завершить вызов"});
    emit("transcript/delta",{role:"user",text:"Завершить звонок"});
    emit("transcript/done",{role:"user",text:"Как завершить звонок?"});
    emit("transcript/done",{role:"user",text:"Не завершай звонок"});
    assert.equal(wire.length,1);
    emit("transcript/done",{role:"user",text:"Харбор, завершить вызов!"});
    emit("transcript/done",{role:"user",text:"Завершить звонок."});
    emit("closed");
    const pulse=rpc(a,"pulse");await tick();
    assert.equal(pulse().ended,true);
    assert.deepEqual(wire.map(x=>x.method),[prefix+"start",prefix+"stop"]);
    assert.equal(o.running(key),false);
});
test("owner reserves one voice call before any await and keeps signalling private",async()=>{
    const {wire,o,a,b,ide,rpc,key,emit,ack}=fixture();
    const first=rpc(a,"start",{model:"untrusted",prompt:"do not forward"});
    const second=rpc(b,"start",{callId:randomUUID()});
    emit("sdp",{sdp:"secret-answer"});emit("started",{version:"v3"});await tick();
    assert.equal(first(),undefined);
    assert.ok(second().error);
    assert.equal(wire.length,1);
    assert.deepEqual(Object.keys(wire[0].params).sort(),["includeStartupContext","outputModality","threadId","transport","version"]);
    assert.equal(wire[0].params.includeStartupContext,false);
    ack("start");await tick();
    assert.equal(first().sdp,"secret-answer");
    assert.equal(o.running(key),true);
    assert.equal(free(o),false);
    emit("transcript/done",{role:"assistant",text:"private transcript"});
    const status=rpc(a,"pulse"),read=rpc(b,"pulse"),stop=rpc(b,"stop");
    o.fromClient(ide,{id:5,method:prefix+"stop",params:{threadId:key}});
    await tick();
    assert.equal(status().assistant,"private transcript");
    assert.ok(read().error&&stop().error);
    assert.equal(wire.length,1);
    assert.doesNotMatch(JSON.stringify([...b.log,...ide.log]),/secret-answer|private transcript/);
    rpc(a,"stop");o.leave(a);
    assert.equal(wire.length,2);
    assert.equal(wire.at(-1).method,prefix+"stop");
    ack("stop");emit("closed");await tick();
    assert.equal(o.busy,false);
    assert.equal(free(o),true);
    const replay=rpc(b,"start");await tick();
    assert.ok(replay().error);assert.equal(wire.length,2);
});
test("a stale folder, pending approval or remote workspace must not start a local voice turn",async()=>{
    const {wire,key,o,rpc,a}=fixture();
    const cwd=process.cwd();
    const moved=rpc(a,"start",{cwd:cwd+"-old"});
    o.requests.set("pending",{key});
    const waiting=rpc(a,"start");
    o.requests.clear();
    const dir=require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(),"voice-move-"));
    try{
        o.projects={dir};
        o.migration=new (require("../lib/moveHost").MoveHost)(o);
        const valid=rpc(a,"check");
        const anchor=require("node:path").join(dir,".harbor-ssh","project");
        require("../lib/model").save(o.migration.path(key),{cwd:anchor});
        const remote=rpc(a,"start");
        await tick();
        assert.ok(moved().error&&waiting().error);
        assert.equal(valid().voice,1);
        assert.match(remote().error,/удалённая папка/);
        assert.equal(wire.length,0);
    }finally{require("node:fs").rmSync(dir,{recursive:true,force:true});}
});
test("disconnect stops a pending offer once and ignores late signals",async()=>{
    const {wire,o,a,b,rpc,emit,ack}=fixture();
    const result=rpc(a,"start");
    o.leave(a);
    emit("sdp",{sdp:"late"});ack("start");ack("stop");emit("closed");await tick();
    assert.equal(result()?.sdp,undefined);
    assert.deepEqual(b.log,[]);
    assert.deepEqual(wire.map(m=>m.method),[prefix+"start",prefix+"stop"]);
    assert.equal(o.busy,false);
});
test("expiring voice does not cancel the underlying task or force an update",async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const {wire,key,o,emit,ack,ready,rpc,a}=fixture();
    await ready();
    o.fromCodex({method:"turn/started",params:{threadId:key,turn:{id:"work"}}});
    t.mock.timers.tick(10000);rpc(a,"pulse");t.mock.timers.tick(10000);
    assert.equal(wire.length,1);
    t.mock.timers.tick(6500);
    assert.equal(wire[1].method,prefix+"stop");
    ack("stop");emit("closed");
    assert.equal(o.active.get(key),"work");
    assert.equal(free(o),false);
    o.fromCodex({method:"turn/completed",params:{threadId:key,turn:{id:"work",status:"completed"}}});
    assert.equal(free(o),true);
});
test("missing Codex files release the voice reservation so the idle owner can recover",async()=>{
    const {wire,o,a,rpc,ready,emit,ack}=fixture();
    await ready();
    o.runtime.broken=true;
    const answer=rpc(a,"pulse");
    await tick();
    assert.match(answer().error,/Файлы Codex/);
    assert.equal(wire.at(-1).method,prefix+"stop");
    ack("stop");emit("closed");
    assert.equal(o.busy,false);
    assert.equal(wire.length,2);
});
test("rejected and unavailable voice return safe errors without exposing provider details",async()=>{
    const {wire,o,a,rpc,ack,emit}=fixture();
    const denied=rpc(a,"start");
    ack("start",{code:-32601,message:"private data"});await tick();
    assert.ok(denied().error);assert.equal(o.busy,false);
    const next=rpc(a,"start",{callId:randomUUID()});
    ack("start");emit("error",{message:"usage limit, private data"});
    ack("stop");emit("closed");await tick();
    assert.match(next().error,/лимит/);
    assert.doesNotMatch(JSON.stringify(a.log),/private data/);
    assert.equal(wire.length,3);
});
test("native voice has a separate channel, unknown or invalid callers never start sessions",async()=>{
    const {wire,o,a,b,ide,key,rpc,emit}=fixture();
    const wrong=rpc(a,"start",{sdp:"not an offer"});
    o.fromClient(a,{id:100,method:prefix+"start",params:{threadId:key}});
    await tick();assert.ok(wrong().error);assert.equal(wire.length,0);
    o.fromClient(ide,{id:101,method:prefix+"start",params:{threadId:key}});
    o.fromCodex({id:wire[0].id,result:{}});
    emit("sdp",{sdp:"native-only"});
    const conflict=rpc(b,"start");
    await tick();assert.ok(conflict().error);
    assert.match(JSON.stringify(ide.log),/native-only/);
    assert.doesNotMatch(JSON.stringify([a.log,b.log]),/native-only/);
    emit("closed");assert.equal(o.busy,false);
});
