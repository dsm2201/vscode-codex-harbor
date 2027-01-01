"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const {Mobile}=require("../lib/mobile");
const {scopeFor,credential}=require("../lib/mobileTrust");
const {MobilePush,keys,subscription}=require("../lib/mobilePush");
const {serverFor,random}=require("../desk/server");
const {userInput}=require("../desk/desk");
const {create}=require("../desk/test/fixture");
function temp(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-pair-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    return root;
}
const whois=async ip=>({Node:{StableID:"test"+ip,ComputedName:"test-phone",User:4,Addresses:[ip+"/32"]},
    UserProfile:{ID:4,LoginName:"tester"}});
const identity={ip:"100.64.0.5",login:"tester"};
function service(root,approve=async()=>true){
    const m=new Mobile(root,()=>{},approve);
    m.trust.whois=whois;m.origin="https://lab.invalid:18443";
    m.mode="pair";m.enabled=true;m.desk=create();
    m.scope=scopeFor("test-self",m.origin,[{id:"local",local:true},{id:"remote"}]);m.bound=m.scope();
    return m;
}
async function setup(t,root,mode="pair"){
    const m=service(root);
    m.mode=mode;
    const server=m.server=serverFor(m.desk,root,m);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    t.after(()=>m.dispose());
    const address="http://127.0.0.1:"+server.address().port;
    const request=(data,client={},extra={})=>new Promise((resolve,reject)=>{
        const req=require("node:http").request(address+"/api",{method:"POST",headers:{
            Host:new URL(m.origin).host,Origin:m.origin,"Tailscale-User-Login":"tester","X-Forwarded-Proto":"https",
            "X-Forwarded-For":client.ip||identity.ip,"X-Handoff-Desk":"1","Content-Type":"application/json",
            "X-Desk-Session":client.session||"",Cookie:client.cookie||"",...extra
        }},res=>{
            let body="";res.on("data",b=>body+=b);res.on("end",()=>{
                const header=res.headers["set-cookie"]?.[0];
                resolve({status:res.statusCode,header,cookie:header?.split(";")[0],...JSON.parse(body)});
            });
        });
        req.on("error",reject);req.end(JSON.stringify(data));
    });
    const pair=async(ip=identity.ip)=>{
        const grant=m.link().split("#")[1];
        const result=await request({action:"unlock",grant},{ip});
        assert.equal(result.status,200);
        assert.equal((await request({action:"unlock",grant},{ip})).status,403);
        return {...result,ip};
    };
    return {m,request,pair};
}
test("only paired phones manage the configured workers, with durable pause, partial failure and no chat writes",async t=>{
    const root=temp(t),{m,request,pair}=await setup(t,root);
    const phone=await pair(),other=await pair("100.64.0.6");
    const command=op=>({action:"workers",op,host:"unknown",command:"unused"});
    const opened=[],calls=[],hosts=[...m.desk.hosts.values()];
    for(const [i,h] of hosts.entries()){
        h.spec.durable=true;
        const b=h.bridge;
        b.connected=false;
        b.open=async()=>{opened.push(i);if(i===2)throw Error("private diagnostic");b.connected=true;};
        b.call=async method=>{
            calls.push(method);
            return method==="handoff/runtime"?{harbor:"3.6.0",state:"ready",pid:12345}:{state:i?"shared":"idle"};
        };
    }
    const grant=m.link(undefined,true).split("#")[1];
    const guest=await request({action:"unlock",grant});
    assert.equal((await request(command("start"),guest)).status,403);
    assert.equal((await request(command("start"),{...phone,cookie:""})).status,403);
    assert.equal((await request(command("other"),phone)).status,409);
    assert.deepEqual(opened,[]);
    m.stopGuest();
    assert.equal((await request({action:"bootstrap"},phone)).workers,true);
    const response=await request(command("start"),phone);
    assert.deepEqual(opened,[0,1,2]);
    assert.deepEqual(response.results.map(r=>r.state),["ready","ready","unavailable"]);
    assert.doesNotMatch(JSON.stringify(response),/private|12345|unknown/);
    const target=hosts[0];
    for(const busy of [{turnId:"turn"},{queued:1},{sending:true},{pending:new Set([1])},{voice:true}]){
        target.chats.set("busy",{pending:new Set(),...busy});
        assert.equal((await request(command("stop"),phone)).status,409);
        assert.ok(target.bridge.connected&&!target.bridge.suspended);
    }
    target.chats.clear();
    const result=await request(command("stop"),phone);
    assert.deepEqual(result.results.map(r=>r.state),["idle","shared","off"]);
    assert.ok(hosts.every(h=>!h.bridge.connected&&h.bridge.suspended));
    assert.ok((await request({action:"bootstrap"},other)).paused);
    for(const action of ["list","watch","send","voice","desktops","activity"]){
        const r=await request({action,host:"m0",threadId:"a"},other);
        assert.equal(r.status,409);assert.ok(r.paused);
    }
    assert.deepEqual(calls,["handoff/runtime","handoff/runtime","handoff/release","handoff/release"]);
    const {MobileWorkers}=require("../lib/mobileWorkers");
    assert.ok(new MobileWorkers(m,root,m.desk).paused);
    assert.deepEqual(opened,[0,1,2]);
    assert.equal((await request(command("start"),other)).paused,false);
    assert.equal(new MobileWorkers(m,root,m.desk).paused,false);
    assert.deepEqual(opened,[0,1,2,0,1,2]);
});
test("a second phone cannot invert a worker transition in progress",async t=>{
    const {m,request,pair}=await setup(t,temp(t));
    const first=await pair(),other=await pair("100.64.0.6");
    const wait=Promise.withResolvers(),entered=Promise.withResolvers();
    for(const h of m.desk.hosts.values()){
        h.spec.durable=true;
        h.bridge.open=async()=>{entered.resolve();await wait.promise;};
        h.bridge.call=async()=>({state:"ready"});
    }
    const start=request({action:"workers",op:"start"},first);
    await entered.promise;
    try{assert.equal((await request({action:"workers",op:"stop"},other)).status,409);}
    finally{wait.resolve();}
    assert.equal((await start).status,200);
});
test("voice signalling is bound to the trusted session, selected device, profile and chat",async t=>{
    const {m,request,pair}=await setup(t,temp(t));
    const phone=await pair(),other=await pair("100.64.0.6");
    const grant=m.link(undefined,true).split("#")[1];
    const guest=await request({action:"unlock",grant});
    const host=m.desk.hosts.get("m0"),bridge=host.bridge,ops=[];
    host.spec.durable=true;
    const original=bridge.call.bind(bridge);
    bridge.call=async(method,p)=>{
        if(method==="handoff/attach")return {protocol:1};
        if(method!=="handoff/voice")return original(method,p);
        ops.push(p.op);
        return {check:{voice:1},start:{sdp:"private-answer"},pulse:{live:true,user:"demo"},stop:{stopped:true}}[p.op];
    };
    const target={host:"m0",threadId:"a"};
    const state=await request({...target,action:"watch"},phone);
    const start={...target,action:"voice",op:"start",cwd:state.meta.cwd,sdp:"offer",callId:crypto.randomUUID()};
    assert.equal((await request(start,guest)).status,403);
    assert.equal((await request(start,{...phone,cookie:""})).status,403);
    assert.equal((await request({...start,cwd:"unrelated"},phone)).status,409);
    assert.equal((await request(start,phone)).sdp,"private-answer");
    assert.equal((await request({...start,callId:crypto.randomUUID()},other)).status,409);
    const pulse={...start,op:"pulse"};
    assert.equal((await request(pulse,other)).status,409);
    assert.equal((await request({...pulse,threadId:"b"},phone)).status,409);
    assert.equal((await request(pulse,phone)).user,"demo");
    assert.ok(host.chats.get("a").voice);
    await host.chats.get("a").release();
    assert.ok(!bridge.calls.some(c=>c.method==="thread/unsubscribe"));
    m.forget(phone.device);
    assert.equal((await request(pulse,phone)).status,403);
    assert.deepEqual(ops,["check","start","pulse","stop"]);
    assert.equal(host.chats.get("a").voice,false);
    assert.equal((await request(start,other)).status,409);
    bridge.thread.cwd+="moved";
    const changed=await request({...start,callId:crypto.randomUUID()},other);
    assert.equal(changed.status,409);
    assert.equal(ops.filter(op=>op==="start").length,1);
    assert.equal(bridge.calls.filter(c=>c.method==="turn/start").length,0);
});
test("paired phone and PC keep separate access across a service restart and selective revocation",async t=>{
    const root=temp(t);
    const previous=await setup(t,root);
    const a=await previous.pair(),b=await previous.pair("100.64.0.6");
    const boot={action:"bootstrap"},resume={action:"resume"};
    assert.match(a.header,/Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=/);
    assert.ok(credential(a.cookie));assert.equal(credential(a.cookie+"; "+b.cookie),null);
    assert.notEqual(a.device,b.device);
    assert.equal((await previous.request(boot,a)).device,a.device);
    assert.equal((await previous.request(boot,{...a,cookie:""})).status,403);
    assert.equal((await previous.request(boot,{...a,cookie:b.cookie})).status,403);
    assert.equal((await previous.request(boot,b)).device,b.device);
    assert.equal(previous.m.trust.list().length,2);
    const disk=fs.readFileSync(previous.m.trust.file(a.device),"utf8");
    for(const text of [a.session,credential(a.cookie),identity.ip,identity.login])assert.ok(!disk.includes(text));
    previous.m.dispose();
    const {m,request}=await setup(t,root,"trusted");
    assert.equal((await request(boot,a)).status,403);
    assert.equal((await request(resume)).status,403);
    assert.equal((await request(resume,{...b,cookie:a.cookie})).status,403);
    assert.equal((await request(resume,a,{"Tailscale-User-Login":"someone else"})).status,403);
    assert.equal((await request(resume,a,{"X-Forwarded-Proto":"http"})).status,403);
    assert.equal((await request(resume,a,{Origin:"https://example.invalid"})).status,403);
    m.trust.whois=async ip=>{const r=await whois(ip);r.Node.StableID="other";return r;};
    assert.equal((await request(resume,a)).status,403);
    m.trust.whois=whois;
    const aa=await request(resume,a),bb={...await request(resume,b),ip:b.ip};
    assert.equal(aa.status,200);assert.equal(bb.status,200);
    assert.equal(aa.device,a.device);assert.notEqual(aa.session,a.session);
    assert.equal((await request(boot,aa)).status,200);
    m.forget(a.device);
    assert.equal((await request(boot,aa)).status,403);
    assert.equal((await request(resume,a)).status,403);
    assert.equal((await request(boot,bb)).status,200);
    const logout=await request({action:"logout"},bb);
    assert.equal(logout.status,200);assert.match(logout.header,/Max-Age=0/);
    assert.equal(m.trust.list().length,0);
});
test("pairing requires approval, a live invitation, one consumer and an unchanged scope",async t=>{
    const root=temp(t);
    for(const reason of ["deny","cancel","timeout","profile","closed","another claim"]){
        let release,enter;
        const started=new Promise(resolve=>enter=resolve);
        const m=service(root,()=>new Promise(resolve=>{release=resolve;enter();}));
        const grant=m.link().split("#")[1];
        const claim=m.claim(grant,identity);await started;
        assert.equal(await m.claim(grant,identity),false);
        if(reason==="cancel")m.attempt=null;
        if(reason==="timeout")m.until=0;
        if(reason==="profile")m.scope=()=>random();
        if(reason==="closed")m.dispose();
        if(reason==="another claim")m.link();
        release(reason!=="deny");
        assert.equal(await claim,false);
        assert.equal(m.trust.list().length,0);
        m.dispose();
    }
});
test("saved access is scoped to the current account and applied routes",async t=>{
    const m=service(temp(t));t.after(()=>m.dispose());
    let profile={home:"lab",id:"one"};
    const local={id:"local",local:true,profile:()=>profile};
    m.scope=scopeFor("self","site",[local,{id:"two"}]);m.bound=m.scope();
    const {secret,id}=await m.claim(m.link().split("#")[1],identity);
    assert.ok(m.current(id));
    profile={...profile,id:"two"};
    assert.equal(m.current(id),false);
    assert.equal(await m.resume(identity,secret),undefined);
    profile=undefined;assert.equal(m.current(id),false);
    profile={id:"one",home:"lab"};
    m.scope=scopeFor("self","site",[local,{id:"other"}]);
    assert.equal(m.current(id),false);
    assert.ok(!m.current("../../../"));
});
test("photo input is bounded and inline only, and the same submission cannot start two turns",async()=>{
    const url="data:image/jpeg;base64,"+Buffer.from([255,216,255,...Array(40).fill(1),255,217]).toString("base64");
    assert.deepEqual(userInput({text:"",images:[url]}),[{type:"image",url}]);
    for(const images of [[url,url,url,url],["file:///local"],["https://example.invalid/image"],["data:image/jpeg;base64,/9j/AAAA"],[url+"A".repeat(1200000)],[{}]])
        assert.throws(()=>userInput({text:"test",images}));
    const d=create(),b=d.hosts.get("m0").bridge;
    const ctx={host:"m0",threadId:"a"};
    await d.perform({...ctx,action:"watch"});
    const p={...ctx,action:"send",text:"photo",images:[url],cwd:b.thread.cwd,nonce:crypto.randomUUID()};
    await Promise.all([d.perform(p),d.perform(p)]);
    const sent=b.calls.filter(c=>c.method==="turn/start");
    assert.equal(sent.length,1);assert.deepEqual(sent[0].p.input[1],{type:"image",url});
});
test("only active, observed chat events notify, without repeating a completed turn",async()=>{
    const d=create(),h=d.hosts.get("m1"),events=[];
    h.notify=(id,event)=>events.push([id,event]);
    await d.perform({host:"m1",threadId:"a",action:"watch"});
    const c=h.chats.get("a");
    c.begin("one");
    h.bridge.notify("item/commandExecution/requestApproval",{turnId:"one",command:"example",cwd:h.bridge.thread.cwd},1);
    for(let i=0;i<2;i++)h.bridge.notify("turn/completed",{turn:{id:"one",status:"completed"}});
    c.begin("two");h.bridge.notify("turn/completed",{turn:{id:"two",status:"failed"}});
    assert.deepEqual(events,[["a","question"],["a","done"],["a","failed"]]);
});
test("push uses private storage, vendor endpoints and encrypted events only, with expiry and revocation",async()=>{
    const calls=[],store=new Map();
    const vault={get:k=>store.get(k),store:(k,v)=>store.set(k,v),delete:k=>store.delete(k)};
    let status=201;
    const push=new MobilePush(vault,id=>id==="one",async(endpoint,p)=>{
        calls.push({endpoint,p});return {status,ok:status===201};
    });
    const sub={endpoint:"https://web.push.apple.com/test",keys:{auth:crypto.randomBytes(16).toString("base64url"),p256dh:keys().publicKey}};
    for(const endpoint of ["https://127.0.0.1/a","https://fcm.googleapis.com.other.invalid/x","http://web.push.apple.com/a","https://web.push.apple.com:42/test","https://guest@web.push.apple.com/test"])
        assert.throws(()=>subscription({...sub,endpoint}));
    const {key}=await push.configure("one",{action:"pushKey"});
    const result=await push.configure("one",{action:"pushSave",subscription:sub});
    assert.deepEqual(result,{enabled:true,key});
    const restored=new MobilePush(vault,push.allowed,push.send);
    restored.watch("one",2,"test","thread");
    restored.notify("test","different","done");restored.notify("test","thread","raw input");
    assert.equal(calls.length,0);
    restored.notify("test","thread","question");await restored.serial("one",()=>{});
    assert.equal(calls.length,1);
    const {p}=calls[0];
    assert.equal(p.redirect,"error");assert.match(p.headers.authorization,/^vapid /);
    assert.equal(p.headers["content-encoding"],"aes128gcm");assert.equal(p.body.byteLength,4096);
    assert.ok(!Buffer.from(p.body).includes("question"));
    status=410;
    restored.notify("test","thread","done");await restored.serial("one",()=>{});
    assert.equal((await restored.configure("one",{action:"pushKey"})).enabled,false);
    restored.forget("one");await restored.serial("one",()=>{});
    assert.equal(store.size,0);
});
test("the installed app shows only a fixed event label and opens the relevant slot",async()=>{
    const listeners={},notices=[],windows=[];
    const self={
        addEventListener:(key,handler)=>listeners[key]=handler,
        registration:{showNotification:(title,data)=>notices.push({title,...data})},
        clients:{matchAll:async()=>[],openWindow:url=>windows.push(url)}
    };
    require("node:vm").runInNewContext(fs.readFileSync(path.join(__dirname,"../desk/public/sw.js"),"utf8"),{self});
    const data={json:()=>({kind:"question",slot:2,text:"private test message",url:"https://other.invalid"})};
    listeners.push({data,waitUntil(){}});
    assert.equal(notices.length,1);
    assert.equal(notices[0].body,"Codex ждёт ответа");
    assert.doesNotMatch(JSON.stringify(notices),/private|invalid/);
    let task;
    listeners.notificationclick({notification:{...notices[0],close(){}},waitUntil:p=>task=p});
    await task;
    assert.deepEqual(windows,["/#slot-2"]);
});
test("device removed during a pending read receives no response data",async t=>{
    const {m,pair,request}=await setup(t,temp(t));
    const first=await pair(),second=await pair("100.64.0.6");
    let go,done;
    const ready=new Promise(r=>go=r);
    m.screen=()=>new Promise(r=>{done=r;go();});
    const pending=request({action:"screen"},first);
    await ready;m.forget(first.device);done({image:"test"});
    const frame=await pending;
    assert.equal(frame.status,403);assert.equal(frame.image,undefined);
    assert.equal((await request({action:"bootstrap"},second)).status,200);
});
test("one-hour QR can be replaced or disabled without disturbing trusted devices",async t=>{
    const {m,pair,request}=await setup(t,temp(t));
    const pc=await pair(),boot={action:"bootstrap"};
    const invite=()=>request({action:"unlock",grant:m.link(undefined,true).split("#")[1]});
    const first=await invite();
    assert.ok(m.guestTimer);assert.equal(first.header,undefined);
    assert.equal((await request(boot,first)).status,200);
    const next=await invite();
    assert.equal((await request(boot,first)).status,403);
    assert.equal((await request(boot,next)).status,200);
    assert.equal((await request({action:"exchange",op:"list",host:"m0",threadId:"a"},next)).status,403);
    m.stopGuest();
    assert.equal((await request(boot,next)).status,403);
    assert.equal((await request(boot,pc)).status,200);
    assert.equal(m.trust.list().length,1);
});
test("private Serve starts again with the same address only for a saved scope and refuses Funnel or a busy port",async t=>{
    const root=temp(t);
    const origin="https://lab.test.ts.net:18443",serviceName="lab.test.ts.net:18443";
    let active=false,publicPort=false,conflict=false;
    t.mock.method(require("../lib/transport"),"exec",async(_,args)=>{
        if(args[0]==="whois")return JSON.stringify(await whois(args[2]));
        if(args[0]==="status")return JSON.stringify({BackendState:"Running",Self:{ID:"test-self",DNSName:"lab.test.ts.net."}});
        return JSON.stringify(active?{AllowFunnel:{[serviceName]:publicPort}}:conflict?{TCP:{18443:{}}}:{});
    });
    t.mock.method(require("node:child_process"),"spawn",(_,args)=>{
        assert.deepEqual(args.slice(0,2),["serve","--https=18443"]);
        assert.match(args[2],/^http:\/\/127\.0\.0\.1:\d+$/);
        const {PassThrough}=require("node:stream");
        const child=new (require("node:events").EventEmitter)();
        active=true;
        Object.assign(child,{stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null,
            kill(){active=false;child.exitCode=0;child.emit("exit");}});
        process.nextTick(()=>child.stdout.write(origin));
        return child;
    });
    const file=require.resolve("../lib/mobile"),old=require.cache[file];
    delete require.cache[file];
    t.after(()=>require.cache[file]=old);
    const {Mobile:Fixture}=require(file);
    const first=new Fixture(root,()=>{},async()=>true),second=new Fixture(root);
    t.after(()=>{first.dispose();second.dispose();});
    await assert.rejects(second.start("trusted"),/профиль/);
    await first.start("pair");
    const {secret,id}=await first.claim(first.link().split("#")[1],identity);
    assert.equal(first.origin,origin);assert.ok(first.current(id));
    first.dispose();assert.equal(active,false);
    conflict=true;await assert.rejects(second.start("trusted"),/Порт/);
    conflict=false;publicPort=true;
    await assert.rejects(second.start("trusted"),/закрыт/);
    assert.equal(active,false);
    publicPort=false;
    await second.start("trusted");
    assert.equal(second.origin,origin);assert.equal(second.timeout,undefined);
    assert.equal((await second.resume(identity,secret)).id,id);
    // Simulate closing the editor, resuming from the tray, then reopening
    // the editor. Only the transport and Tailscale identity are stubbed.
    const b=require("../lib/background"),{save}=require("../lib/model");
    const c={format:1,version:b.version,profile:null,id:crypto.randomUUID(),origin,scope:second.bound};
    save(b.file(root,"background.json"),c);
    second.dispose();
    const worker=require("../lib/standalone").create(root,c);
    t.after(()=>worker.dispose());
    await worker.start("trusted");
    assert.ok(worker.enabled);
    assert.equal((await worker.resume(identity,secret)).id,id);
    save(b.file(root,"stopped"),true);
    assert.equal(await worker.resume(identity,secret),undefined);
    worker.dispose();assert.equal(active,false);
    await second.start("trusted");
    assert.equal((await second.resume(identity,secret)).id,id);
    second.forget(id);assert.equal(active,false);
});
