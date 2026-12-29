"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {Owner,location}=require("../lib/deskHost");
const {activity,readActivity,grant,grants,shouldAccept}=require("../lib/deskActivity");
const {randomUUID}=require("node:crypto");
const {rdpAddress,Screen}=require("../lib/screen");
const {PassThrough}=require("node:stream");
const {EventEmitter}=require("node:events");
const {Mobile}=require("../lib/mobile");
const {serverFor,random}=require("../desk/server");
const {serverCommand}=require("../lib/transport");
test("fold only the Windows drive in app-server comparisons",()=>{
    const {sameFolder}=require("../lib/deskActivity");
    assert.ok(sameFolder("D:\\Projects\\Work","d:\\Projects\\Work"));
    for(const cwd of ["d:\\Projects\\work","D:\\Projects\\Other","E:\\Projects\\Work",null])
        assert.ok(!sameFolder("D:\\Projects\\Work",cwd));
    assert.ok(!sameFolder(undefined,undefined));
});
function setup(){
    const out=[],agent=new Owner(m=>out.push(m));
    let init=false;
    const client=()=>{
        const s={writable:true,received:[],write:line=>s.received.push(JSON.parse(line))};
        agent.join(s);agent.fromClient(s,{method:"initialize",params:{},id:1});
        if(!init){agent.fromCodex({id:out[0].id,result:{userAgent:"fake"}});init=true;}
        agent.fromClient(s,{method:"initialized"});return s;
    };
    return {agent,client,out};
}
const root=t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"DeskPlus-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
};
test("an active turn survives losing all clients and the pending question can be answered exactly once",()=>{
    const {agent,client,out}=setup(),a=client(),params={threadId:"first",clientUserMessageId:"unique"};
    const start={method:"turn/start",params,id:42};
    agent.fromClient(a,start);
    const id=out.at(-1).id;
    agent.leave(a);
    assert.ok(agent.busy);
    agent.fromCodex({id,result:{turn:{id:"t",status:"inProgress"}}});
    agent.fromCodex({id:0,method:"item/fileChange/requestApproval",params:{threadId:"first",turnId:"t"}});
    assert.ok(agent.busy);
    const b=client(),c=client(),d=client();
    for(const s of [b,c])agent.fromClient(s,{id:5,method:"handoff/attach",params:{threadId:"first"}});
    assert.equal(b.received.at(-2).result.active,"t");
    assert.equal(c.received.at(-1).id,0);
    agent.fromClient(d,{id:0,result:{decision:"accept"}});
    assert.equal(agent.requests.size,1);
    agent.fromClient(c,{id:0,result:{decision:"decline"}});
    agent.fromClient(b,{id:0,result:{decision:"accept"}});
    assert.equal(b.received.at(-1).method,"serverRequest/resolved");
    assert.deepEqual(out.filter(m=>m.id===0),[{id:0,result:{decision:"decline"}}]);
    agent.fromCodex({method:"turn/completed",params:{threadId:"first",turn:{id:"t",status:"completed"}}});
    assert.equal(agent.busy,false);assert.equal(d.received.length,1);
    agent.fromClient(b,start);
    assert.ok(b.received.at(-1).error);
    assert.equal(out.filter(m=>m.method==="turn/start").length,1);
    assert.equal(out.filter(m=>m.method==="initialize").length,1);
});
test("closing and reopening a tab retires the old prompt on its transport only",()=>{
    const {agent,client,out}=setup(),a=client(),b=client(),params={threadId:"first"};
    agent.active.set("first","t");
    for(const s of [a,b])agent.link(s,"first");
    agent.fromCodex({id:9,method:"item/fileChange/requestApproval",params:{...params,turnId:"t"}});
    agent.fromClient(a,{id:20,method:"thread/unsubscribe",params});
    agent.fromClient(a,{id:9,result:{decision:"accept"}});
    assert.equal(agent.requests.size,1);
    assert.ok(!out.some(m=>m.id===9));
    agent.fromClient(a,{id:21,method:"handoff/attach",params});
    agent.fromClient(a,{id:22,method:"handoff/attach",params});
    assert.equal(a.received.filter(m=>m.id===9).length,2);
    assert.equal(b.received.filter(m=>m.id===9).length,1);
    agent.fromClient(b,{id:9,result:{decision:"decline"}});
    agent.fromClient(a,{id:9,result:{decision:"accept"}});
    assert.deepEqual(out.filter(m=>m.id===9),[{id:9,result:{decision:"decline"}}]);
});
test("late resume and start acknowledgements do not reattach a closed tab or stop its turn",()=>{
    const {agent,client,out}=setup(),s=client(),params={threadId:"first"};
    agent.fromClient(s,{id:2,method:"thread/resume",params});
    const resume=out.at(-1).id;
    agent.fromClient(s,{id:3,method:"turn/start",params});
    const start=out.at(-1).id;
    agent.fromClient(s,{id:4,method:"thread/unsubscribe",params});
    assert.equal(s.received.at(-1).result.status,"unsubscribed");
    assert.ok(!out.some(m=>m.method==="thread/unsubscribe"));
    agent.fromCodex({id:resume,result:{thread:{id:"first"}}});
    agent.fromCodex({id:start,result:{turn:{id:"turn"}}});
    assert.ok(!s.chats.has("first"));
    assert.equal(agent.active.get("first"),"turn");
});
test("a resolved prompt without threadId reaches only viewers of the original conversation",()=>{
    const {agent,client}=setup(),a=client(),b=client();
    agent.link(a,"first");agent.link(b,"other");
    agent.fromCodex({id:0,method:"item/fileChange/requestApproval",params:{threadId:"first",turnId:"t"}});
    agent.fromCodex({method:"serverRequest/resolved",params:{requestId:0,threadId:"other"}});
    assert.ok(agent.requests.has(0));
    agent.fromCodex({method:"serverRequest/resolved",params:{requestId:0}});
    assert.equal(agent.requests.size,0);
    assert.deepEqual(a.received.at(-1).params,{threadId:"first",requestId:0});
    assert.equal(b.received.length,1);
});
test("a thousand reopened prompts produce one answer each across two clients",()=>{
    const {agent,client,out}=setup(),a=client(),b=client(),params={threadId:"test"};
    const before=out.length;
    for(let id=0;id<1000;id++){
        const turn={id:"t"+id};
        agent.fromCodex({method:"turn/started",params:{...params,turn}});
        agent.link(a,"test");agent.link(b,"test");
        agent.fromCodex({id,method:"item/fileChange/requestApproval",params:{...params,turnId:turn.id}});
        agent.fromClient(a,{id:"exit"+id,method:"thread/unsubscribe",params});
        agent.fromClient(a,{id,result:{decision:"decline"}});
        assert.equal(agent.requests.size,1);
        agent.fromClient(a,{id:"open"+id,method:"handoff/attach",params});
        agent.fromClient(b,{id,result:{decision:"decline"}});
        agent.fromClient(a,{id,result:{decision:"decline"}});
        agent.fromCodex({method:"turn/completed",params:{...params,turn}});
    }
    assert.deepEqual(out.slice(before).map(m=>m.id),Array.from({length:1000},(_,i)=>i));
    assert.equal(agent.active.size,0);
    assert.equal(agent.requests.size,0);
    assert.equal(agent.busy,false);
});
test("two windows cannot start competing turns or reconfigure a working thread",()=>{
    const {agent,client,out}=setup(),a=client(),b=client();
    const params={threadId:"t"};
    agent.fromClient(a,{id:2,method:"thread/resume",params});
    agent.fromCodex({id:out.at(-1).id,result:{thread:{id:"t"},model:"m"}});
    agent.fromClient(a,{id:3,method:"turn/start",params});
    agent.fromClient(b,{id:4,method:"turn/start",params});
    assert.ok(b.received.at(-1).error);
    agent.fromCodex({id:out.at(-1).id,result:{turn:{id:"turn"}}});
    agent.fromClient(b,{id:5,method:"thread/resume",params});
    assert.equal(out.at(-1).method,"thread/read");
    agent.fromCodex({id:out.at(-1).id,result:{thread:{id:"t",turns:[]}}});
    assert.equal(b.received.at(-1).result.model,"m");
    assert.equal(b.received.at(-1).id,5);
    agent.fromClient(a,{id:6,method:"thread/unsubscribe",params});
    assert.equal(out.filter(m=>m.method==="thread/unsubscribe").length,0);
});
test("a lost IDE tool is never executed twice and cannot run in the phone client",()=>{
    const {agent,client,out}=setup(),a=client(),phone=client();
    phone.mobile=true;
    for(const s of [phone,a])agent.fromClient(s,{id:5,method:"handoff/attach",params:{threadId:"first"}});
    const event={id:71,method:"item/tool/call",params:{threadId:"first",turnId:"t"}};
    agent.fromCodex(event);
    assert.equal(a.received.at(-1).id,71);
    assert.notEqual(phone.received.at(-1).id,71);
    agent.leave(a);
    assert.equal(out.at(-1).id,71);
    assert.ok(out.at(-1).error);
    agent.fromCodex({...event,id:72});
    assert.equal(out.at(-1).id,72);
    assert.ok(out.at(-1).error);
    assert.equal(agent.requests.size,0);
});
test("pipe names separate accounts and Windows sessions, never session zero",()=>{
    const here={LOCALAPPDATA:"base",HANDOFF_SESSION:"6",HANDOFF_PROFILE_HOME:"one"};
    assert.notEqual(location(here),location({...here,HANDOFF_SESSION:"7"}));
    assert.notEqual(location(here),location({...here,HANDOFF_PROFILE_HOME:"two"}));
    assert.throws(()=>location({...here,HANDOFF_SESSION:"0"}));
});
test("rules require a precise opt-in with a deadline, host, command and cwd",t=>{
    const dir=root(t),cwd="D:\\Work",host="a".repeat(20);
    const req={method:"item/commandExecution/requestApproval",params:{cwd,command:"npm test",availableDecisions:["accept","decline"]}};
    const check=patch=>shouldAccept(dir,host,cwd,{...req,params:{...req.params,...patch}});
    assert.equal(check({}),false);
    grant(dir,host,cwd,["npm test","del *"]);
    assert.equal(check({}),true);
    for(const patch of [{cwd:"D:\\Other"},{command:"npm test && whoami"},{command:"del *"},{command:"NPM TEST"},{availableDecisions:["decline"]},{extraPermissions:{}},{networkApprovalContext:{}},{reason:"request elevation"},{commandActions:[{command:"other"}]}])assert.equal(check(patch),false);
    assert.equal(shouldAccept(dir,"local",cwd,req),false);
    assert.equal(shouldAccept(dir,host,cwd,{...req,method:"item/permissions/requestApproval"}),false);
    assert.deepEqual(grants(dir,host,cwd,Date.now()+3601000),[]);
    grant(dir,host,cwd,[]);assert.equal(check({}),false);
});
test("per-window activity never serializes prompts, commands or tool arguments",t=>{
    const dir=root(t),key=randomUUID(),started=Date.now()-process.uptime()*1000;
    const records=activity(dir,()=>{},{CODEX_ACCOUNT_PROFILES_HOST_PID:process.pid,CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:started});
    records.event("local",key,{method:"turn/started",params:{turn:{id:"t"}}});
    records.event("local",key,{method:"item/started",params:{turnId:"t",item:{type:"commandExecution",command:"secret"}}});
    records.flush();
    const item=readActivity(dir).get(key);
    assert.equal(item.commands,1);assert.equal(item.state,"tools");
    assert.equal(fs.readFileSync(item.file,"utf8").includes("secret"),false);
    records.event("local",key,{method:"handoff/progress",params:{state:"linked",next:randomUUID()}});
    records.event("local",key,{method:"turn/started",params:{turn:{id:"t"}}});
    assert.equal(records.rows.get(key).transfer,"linked");
    records.event("local",key,{method:"turn/started",params:{turn:{id:"new"}}});
    assert.equal(records.rows.get(key).next,undefined);
    assert.equal(records.rows.get(key).transfer,undefined);
    assert.equal(readActivity(dir,process.pid,Date.now()+40000,started).size,0);
    records.forget(key);
    assert.equal(readActivity(dir).size,0);
});
test("RDP only targets a private Tailscale address, relay modes have fixed arguments",()=>{
    assert.equal(rdpAddress("100.64.1.1"),"100.64.1.1");
    for(const address of ["8.8.8.8","100.128.1.2","100.64.1.2 /admin","127.0.0.1"])assert.throws(()=>rdpAddress(address));
    const ps=mode=>Buffer.from(serverCommand({host:"demo",name:"desk"},mode).split(" ").at(-1),"base64").toString("utf16le");
    assert.match(ps("desk"),/bridge --desk$/);assert.match(ps("screen"),/bridge --screen$/);
    assert.match(ps("screen; whoami"),/bridge$/);
});
test("screen allows a single frame in flight, stops on close and denies unrecognized modes",async()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:0});
    const s=new Screen(()=>child);
    await assert.rejects(s.frame("input"));
    const frame=s.frame("preview");await assert.rejects(s.frame("live"));
    child.stdout.write("WAIT\n");assert.deepEqual(await frame,{waiting:true});
    const p=s.frame("large");child.stdout.write("/9j/AAAA\n");
    assert.match((await p).image,/^data:image\/jpeg/);
    s.stop();assert.ok(child.stdin.writableEnded);
});
test("a late pending frame cannot stop a new screen, even during a pipe failure",async()=>{
    const calls=[],children=[];
    let receive,dispose;
    const panel={visible:true,webview:{
        postMessage:m=>calls.push(m),onDidReceiveMessage:fn=>receive=fn
    },onDidDispose:fn=>dispose=fn,onDidChangeViewState(){}};
    const screen=()=>{
        const c=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:0});
        children.push(c);return c;
    };
    const vs={ThemeIcon:class{},ViewColumn:{Active:1},workspace:{isTrusted:true},window:{createWebviewPanel:()=>panel}};
    require("../lib/screen").showScreen(vs,{extensionPath:path.resolve(__dirname,".."),subscriptions:[]},{spec:{screen},name:"Test"});
    await receive({action:"start"});
    const first=receive({action:"frame",mode:"preview"});
    const stopped=receive({action:"stop"});
    const second=receive({action:"start"});
    await Promise.all([first,stopped,second]);
    assert.ok(calls.at(-1).started);
    assert.ok(children[0].stdin.writableEnded);
    assert.ok(!children[1].stdin.writableEnded);
    const frame=receive({action:"frame",mode:"live"});
    children[1].stdout.write("WAIT\n");
    await frame;
    assert.ok(calls.at(-1).waiting);
    const failed=receive({action:"frame",mode:"large"});
    children[1].stdout.emit("error",Error("lost"));
    await failed;
    assert.ok(calls.at(-1).stopped);
    assert.equal(calls.filter(c=>c.stopped).length,2);
    dispose();
});
test("mobile requires private proxy, one-use QR and same client, denies shutdown, expires and revokes",async t=>{
    const dir=root(t),mobile=new Mobile(dir);
    mobile.enabled=true;mobile.origin="https://test.invalid:18443";
    const desk={sweep(){},perform(){return {hosts:[]}}};
    const s=serverFor(desk,dir,mobile);mobile.server=s;
    await new Promise(resolve=>s.listen(0,"127.0.0.1",resolve));t.after(()=>mobile.dispose());
    const req=(data,token="",headers={})=>new Promise((resolve,reject)=>{
        const request=require("node:http").request({hostname:"127.0.0.1",port:s.address().port,path:"/api",method:"POST",
            headers:{host:"test.invalid:18443",origin:mobile.origin,"tailscale-user-login":"u","x-forwarded-for":"100.65.1.2","x-forwarded-proto":"https","x-desk-session":token,"content-type":"application/json","x-handoff-desk":"1",...headers}},r=>{
            let body="";r.on("data",b=>body+=b);r.on("end",()=>resolve({code:r.statusCode,...JSON.parse(body)}));
        });request.on("error",reject);request.end(JSON.stringify(data));
    });
    const data={action:"unlock",grant:mobile.link().split("#")[1]};
    assert.equal((await req(data,"",{"tailscale-user-login":""})).code,403);
    assert.equal((await req(data,"",{origin:"https://other.invalid"})).code,403);
    const a=await req(data);
    assert.equal(a.code,200);assert.equal((await req(data)).code,403);
    assert.equal((await req({action:"bootstrap"},a.session)).mobile,true);
    assert.equal((await req({action:"bootstrap"},a.session,{"x-forwarded-for":"100.65.1.3"})).code,403);
    assert.equal((await req({action:"close"},a.session)).code,403);
    let started,finish;
    const waiting=new Promise(resolve=>started=resolve);
    mobile.screen=()=>new Promise(resolve=>{finish=resolve;started();});
    const late=req({action:"screen"},a.session);
    await waiting;
    assert.equal((await req({action:"logout"},a.session)).code,200);
    finish({image:"test"});
    const frame=await late;
    assert.equal(frame.code,403);assert.equal(frame.image,undefined);
    assert.equal((await req({action:"bootstrap"},a.session)).code,403);
    const grant=mobile.link().split("#")[1];mobile.until=Date.now()-1;
    assert.equal((await req({action:"unlock",grant})).code,403);
    assert.equal((await req({action:"bootstrap"},random())).code,403);
});
