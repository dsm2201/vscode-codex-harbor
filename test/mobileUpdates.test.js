"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {MobileUpdates}=require("../lib/mobileUpdates");
const {request,listener,unsafe}=require("../lib/windowUpdate");
const target="6.1.0",yes=()=>true;
function temp(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-roll-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return dir;
}
function setup(t,flags={}){
    const dir=temp(t),events=[],calls=[];
    fs.writeFileSync(path.join(dir,"update-order.json"),JSON.stringify(["local","second","first"]));
    const hosts=["first","local","second"].map(id=>{
        const f=path.join(dir,id),opts=flags[id]||{};
        let tick;
        function editor(version){
            tick=listener({workspace:id,version,unsafe:()=>opts.issue,
                async install(v){
                    assert.equal(v,target);
                    events.push(id+" install");
                    opts.issue=opts.after;
                    return opts.code||"installed";
                },
                async reload(){
                    events.push(id+" reload");
                    if(!opts.stall)editor(target);
                }});
        }
        editor(opts.current?target:"6.0.0");
        const bridge={connected:true,async open(){if(opts.offline)throw Error();},
            async call(method,p){
                assert.equal(method,"handoff/windowUpdate");
                calls.push(id+" "+p.op);
                const result=request(f,p,!!opts.busy);
                if(result.state==="updated")events.push(id+" activated");
                await tick(f,yes);
                if(opts.drop===p.op){this.connected=false;throw Error("lost");}
                return result;
            }};
        return {spec:{id,name:id,local:id==="local",durable:true},bridge};
    });
    const w={m:{bound:"b".repeat(64),mode:"trusted"},file:"on",active:0,hosts,busy:()=>false};
    const service={async latest(){events.push("latest");return {version:target};},async sleep(){}};
    return {dir,w,service,events,calls,m:new MobileUpdates(w,dir,service)};
}
test("signed rollout waits for each new editor and updates the serving PC last, even after lost acknowledgements",async t=>{
    const {w,m,events,calls}=setup(t,{second:{drop:"start"},first:{drop:"reload"}});
    assert.equal(m.start(yes).running,true);
    assert.equal(w.active,1);
    m.start(yes);
    await m.pending;
    assert.deepEqual(events,["latest",...["second","first","local"].flatMap(id=>["install","reload","activated"].map(x=>id+" "+x))]);
    assert.equal(calls.filter(s=>!s.endsWith("status")).length,6);
    assert.deepEqual(m.view().rows.map(r=>r.state),["updated","updated","updated"]);
    assert.equal(w.active,0);assert.equal(w.updating,false);
});
test("no reload for unavailable, busy, current or newly dirty editors",async t=>{
    const {m,events}=setup(t,{second:{offline:true},first:{busy:true},local:{current:true}});
    m.start(yes);await m.pending;
    assert.deepEqual(m.view().rows.map(r=>r.state),["unavailable","busy","current"]);
    assert.deepEqual(events,["latest"]);
    const b=setup(t,{second:{after:"dirty"},first:{code:"invalid"}});
    b.m.start(yes);await b.m.pending;
    assert.deepEqual(b.m.view().rows.map(r=>r.state),["dirty","invalid","skipped"]);
    assert.deepEqual(b.events,["latest","second install","first install"]);
});
test("a missing activation pauses the rollout, status after gateway restart never resends",async t=>{
    const {m,w,dir,service,calls}=setup(t,{second:{stall:true}});
    m.start(yes);await m.pending;
    assert.deepEqual(m.view().rows.map(r=>r.state),["verify","skipped","skipped"]);
    const f=path.join(dir,"second");
    await listener({version:target,workspace:"wrong"})(f,yes);
    assert.equal((await m.read()).rows[0].state,"verify");
    await listener({version:target,workspace:"second"})(f,yes);
    const fresh=new MobileUpdates(w,dir,service);
    assert.equal((await fresh.read()).rows[0].state,"updated");
    assert.equal(calls.filter(s=>!s.endsWith("status")).length,2);
});
test("pairing, paused, busy or revoked access cannot start an installation",async t=>{
    const {m,w,calls}=setup(t);
    w.m.mode="pair";assert.throws(()=>m.start(yes));
    w.m.mode="trusted";w.paused=true;assert.throws(()=>m.start(yes));
    w.paused=false;w.busy=yes;assert.throws(()=>m.start(yes));
    w.busy=()=>false;assert.throws(()=>m.start(()=>false));
    let trusted=true;
    m.start(()=>trusted);trusted=false;await m.pending;
    assert.deepEqual(calls,[]);
});
test("owner RPC checks the Codex queue after install and blocks non-mobile requests",async t=>{
    const f=path.join(temp(t),"owner");
    const owner=new (require("../lib/deskHost").Owner)(()=>assert.fail("forwarded to Codex"));
    const s={ready:true,writable:true};
    owner.clients.add(s);
    owner.runtime={file:f,current:{async call(method){
        if(method==="thread/loaded/list")return {data:["one"]};
        if(method==="thread/read")return {thread:{id:"one",cwd:"workspace",status:{type:"idle"}}};
        if(method==="thread/queue/list")return {data:[{}]};
        throw Error();
    }}};
    const id=randomUUID(),rpc=op=>new Promise(resolve=>{
        s.write=raw=>resolve(JSON.parse(raw));
        owner.fromClient(s,{method:"handoff/windowUpdate",params:{op,target,id},id:55});
    });
    assert.ok((await rpc("start")).error);
    s.mobile=true;
    assert.equal((await rpc("start")).result.state,"waiting");
    await listener({version:"5.1.0",workspace:"one",unsafe:()=>{},install:async()=>"installed"})(f,yes);
    assert.equal((await rpc("reload")).result.state,"busy");
    assert.equal((await rpc("status")).result.state,"installed");
});
test("window claims are exclusive, recheck unsaved tabs before reload and reject invalid operations",async t=>{
    const f=path.join(temp(t),"owner"),p={id:randomUUID(),target,op:"start"};
    assert.throws(()=>request(f,{...p,op:"execute"}));
    assert.throws(()=>request(f,{...p,target:"../package"}));
    assert.equal(request(f,p).state,"waiting");
    assert.equal(request(f,{...p,id:randomUUID()}).state,"busy");
    let installs=0,reloads=0,dirty=false;
    const cfg={workspace:"one",version:"5.1.0",unsafe:()=>dirty?"dirty":undefined,
        install:async()=>{installs++;return "installed";},reload:async()=>{reloads++;}};
    const a=listener(cfg),b=listener(cfg);
    await Promise.all([a(f,yes),b(f,yes)]);
    assert.equal(request(f,p).state,"installed");
    assert.equal(request(f,{...p,op:"reload"}).state,"reload");
    dirty=true;
    await a(f,yes);
    assert.equal(request(f,p).state,"dirty");
    assert.equal(installs,1);assert.equal(reloads,0);
    const vs={workspace:{isTrusted:true,textDocuments:[]},window:{tabGroups:{all:[{tabs:[{isDirty:true}]}]}}};
    assert.equal(unsafe(vs,{}),"dirty");
    vs.workspace.isTrusted=false;
    assert.equal(unsafe(vs,{}),"changed");
});
