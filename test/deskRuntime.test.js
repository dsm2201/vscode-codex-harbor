"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {Owner,location,claim,existing}=require("../lib/deskHost");
const {Runtime,readLostPage}=require("../lib/deskRuntime");
const {resolveCodex,cliPath}=require("../lib/codexInstall");
const {runtimeReport,runtimeIssues}=require("../lib/diagnose");
const {stage,refreshLauncher}=require("../lib/setup");
function temp(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"desk-upgrade-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:120}));
    return dir;
}
function install(dir,n,active=true){
    const version="33.1."+n,name="openai.chatgpt-"+version+"-win32-x64",root=path.join(dir,name);
    const bin=path.join(root,"bin","windows-x86_64");
    fs.mkdirSync(bin,{recursive:true});
    for(const f of ["codex.exe","codex-code-mode-host.exe","codex-command-runner.exe","codex-windows-sandbox-setup.exe","rg.exe"])
        fs.writeFileSync(path.join(bin,f),"fake "+n);
    if(active)fs.writeFileSync(path.join(dir,"extensions.json"),JSON.stringify([{identifier:{id:"openai.chatgpt"},relativeLocation:name,version}]));
    return {root,bin,exe:path.join(bin,"codex.exe"),version};
}
function viewer(owner){
    const responses=[];
    const s={writable:true,write:r=>responses.push(JSON.parse(r)),responses};
    owner.join(s);s.ready=true;return s;
}
test("lost pages cannot pin an idle owner, but other clients and mutations survive disconnect",()=>{
    const sent=[],o=new Owner(m=>sent.push(m)),a=viewer(o),b=viewer(o);
    for(const [s,id,method] of [[a,1,"thread/items/list"],[a,2,"thread/turns/list"],[b,3,"thread/items/list"],[a,4,"thread/resume"]])
        o.fromClient(s,{id,method,params:{threadId:"chat"}});
    assert.equal(o.jobs.size,4);
    o.leave(a);
    assert.equal(o.jobs.size,2);
    for(const m of sent.slice(0,3))o.fromCodex({id:m.id,result:{data:[]}});
    assert.equal(a.responses.length,0);
    assert.deepEqual(b.responses.map(r=>r.id),[3]);
    assert.ok(o.busy);
    o.fromCodex({id:sent[3].id,result:{}});
    assert.equal(o.busy,false);
});
test("legacy history recovery is read-only and requires stable, matching persisted idle data",async()=>{
    const meta={id:"chat",path:"disk",cwd:"project",updatedAt:123,status:{type:"idle"}};
    const params={threadId:"chat",turnId:"t",cursor:"opaque",limit:100};
    const page={data:[{text:"line\u2028break"}],nextCursor:"next"};
    let trace=[],count=0,stopped=0,probe=meta;
    const options={params,method:"thread/items/list",current:()=>true,live:async()=>meta,
        open:()=>{count++;return {send:m=>trace.push(m.method),stop:()=>stopped++,
            call:async(method,p)=>{
                trace.push(method);
                if(method==="thread/read")return {thread:probe};
                if(method==="thread/items/list")assert.equal(p,params);
                return page;
            }};}};
    for(const method of ["thread/resume","turn/start","thread/archive","thread/queue/add","command/exec"])
        assert.equal(await readLostPage({...options,method}),undefined);
    for(const extra of [{ephemeral:true},{id:"other"},{path:null},{status:{type:"active"}}])
        assert.equal(await readLostPage({...options,live:async()=>({...meta,...extra})}),undefined);
    assert.equal(count,0);
    assert.deepEqual(await readLostPage(options),page);
    assert.deepEqual(trace,["initialize","initialized","thread/read","thread/items/list"]);
    for(const mismatch of [{id:"other"},{path:"other"},{updatedAt:124},{cwd:"other"}]){
        trace=[];probe={...meta,...mismatch};
        assert.equal(await readLostPage(options),undefined);
        assert.ok(!trace.includes("thread/items/list"));
    }
    probe=meta;let calls=0;
    assert.equal(await readLostPage({...options,live:async()=>calls++?{...meta,updatedAt:456}:meta}),undefined);
    assert.equal(count,stopped);
});
function fixture(t){
    const dir=temp(t),first=install(dir,1);
    const engines=[],trace=[],opts={};
    const threadId="a",cwd="D:\\sensitive";
    class Fake {
        constructor(install,args,env,receive){
            this.install=install;this.pid=engines.length+1;
            this.receive=m=>receive(this,m);
            this.args=args;this.env=env;engines.push(this);
        }
        stop(){this.stopped=true;}
        send(m){trace.push({pid:this.pid,...m});}
        async call(method,p){
            this.send({method,params:p});
            if(opts.pause&&method==="initialize")await opts.pause;
            if(method==="initialize")return {userAgent:"fake"};
            if(method==="account/read")return {account:{type:"chatgpt",email:opts.different&&this.pid>1?"other":"secret@email"}};
            if(method==="thread/loaded/list")return {data:opts.empty?[]:[threadId]};
            if(method==="thread/queue/list")return {data:opts.queued?[{}]:[]};
            if(method==="thread/settings/update"){this.folder=p.cwd;return {};}
            if(method==="thread/read")return {thread:{id:threadId,ephemeral:opts.ephemeral,cwd:opts.wrong&&this.pid>1?"C:\\other":this.folder||cwd,
                status:{type:this.pid>1&&!this.folder?"notLoaded":opts.active?"active":"idle"}}};
            if(method==="thread/resume"){
                if(opts.fail)throw Error("secret app-server payload");
                return {thread:{id:threadId,cwd,status:{type:"idle"}}};
            }
            throw Error("unexpected "+method);
        }
    }
    const o=new Owner(m=>r.current.send(m));
    const s=viewer(o),file=path.join(dir,"owner");
    o.started=true;o.init={userAgent:"old"};o.initParams={clientInfo:{name:"test"}};
    o.metadata.set(threadId,{cwd,approvalPolicy:"on-request"});o.link(s,threadId);
    s.watched=new Set([threadId]);o.finished.set(threadId,"completed");
    const r=o.runtime=new Runtime(o,{file,args:["app-server"],env:{HANDOFF_CODEX:first.exe,CODEX_HOME:"profile"},
        resolve:()=>resolveCodex(first.exe,dir),version:async()=>"0.1.0",engine:Fake,exit:()=>assert.fail()});
    r.start();
    const update=()=>install(dir,2);
    const turn=(nonce="once")=>({id:42,method:"turn/start",params:{threadId,clientUserMessageId:nonce,input:["secret"]}});
    return {dir,first,o,r,s,update,trace,opts,engines,turn,file};
}
test("manifest beats stale HANDOFF_CODEX, deleted folder and a newer unselected directory",t=>{
    const dir=temp(t),first=install(dir,1),next=install(dir,2);install(dir,10,false);
    assert.equal(cliPath(first.root),next.exe);
    fs.rmSync(first.root,{recursive:true});
    assert.equal(resolveCodex(first.exe,dir).exe,next.exe);
    fs.unlinkSync(path.join(next.bin,"codex-code-mode-host.exe"));
    assert.equal(resolveCodex(first.exe,dir),undefined);
});
test("open Desk swaps just the idle engine, retaining the profile, thread, policy and viewers",async t=>{
    const {r,o,s,update,trace,engines,file}=fixture(t);
    const v=viewer(o);o.link(v,"a");const selected=update();
    r.check();await r.transition;
    assert.equal(engines.length,2);assert.equal(r.current.install.exe,selected.exe);
    assert.equal(r.info.version,selected.version);assert.equal(r.info.cli,"0.1.0");
    assert.equal(engines[0].stopped,true);assert.equal(r.current.env.CODEX_HOME,"profile");
    assert.equal(o.metadata.get("a").approvalPolicy,"on-request");
    assert.equal(o.finished.get("a"),"completed");assert.ok(s.watched.has("a"));
    assert.deepEqual(trace.filter(m=>m.method==="thread/resume").map(m=>m.params),[{threadId:"a",excludeTurns:true}]);
    engines[0].receive({method:"turn/started",params:{threadId:"a",turn:{id:"stale"}}});
    assert.equal(o.active.size,0);
    r.current.receive({method:"turn/started",params:{threadId:"a",turn:{id:"new"}}});
    for(const c of [s,v])assert.equal(c.responses.at(-1).params.turn.id,"new");
    assert.doesNotMatch(fs.readFileSync(file+".log","utf8"),/secret|sensitive|email|profile|auth|input|exe"/i);
});
test("upgrading a rebound Desk tab verifies the candidate's actual folder without a user turn",async t=>{
    const {o,r,trace,update}=fixture(t);
    const cwd="D:\\it\\Rebound";
    o.metadata.get("a").cwd=cwd;
    o.projects={
        cwd:(id,raw)=>id==="a"&&raw==="D:\\sensitive"?cwd:raw,
        projectThread(t){t.cwd=this.cwd(t.id,t.cwd);},
        prepare:(method,p)=>({...p,cwd,runtimeWorkspaceRoots:[cwd]})
    };
    const target=update();
    r.check();await r.transition;
    assert.equal(r.current.install.exe,target.exe);
    assert.equal(r.current.folder,cwd);
    assert.equal(trace.filter(m=>m.method==="thread/resume").length,1);
    assert.equal(trace.filter(m=>m.method==="turn/start").length,0);
    assert.equal(trace.filter(m=>m.method==="thread/settings/update").length,1);
});
for(const what of ["directory","helper","in-place"]){
    test("live server with obsolete "+what+" recovers exactly once",async t=>{
        const {dir,r,first,engines}=fixture(t);
        if(what==="directory")fs.rmSync(first.root,{recursive:true});
        if(what==="helper")fs.unlinkSync(path.join(first.bin,"codex-code-mode-host.exe"));
        if(what!=="in-place"){
            r.check();assert.equal(r.info.state,"missing");assert.equal(engines.length,1);
            install(dir,2);
        }else fs.appendFileSync(first.exe,"new version");
        r.check();await r.transition;
        for(let i=0;i<50;i++)r.check();
        assert.equal(engines.length,2);assert.equal(r.info.state,"ready");
        assert.equal(r.info.reason,what==="directory"?"executableMissing":what==="helper"?"helperMissing":"filesReplaced");
    });
}
test("healthy checks and new clients never restart a working app-server",t=>{
    const {o,r,engines}=fixture(t);
    for(let i=0;i<20;i++)r.input(viewer(o),{method:"initialize",id:i,params:{}});
    assert.equal(engines.length,1);assert.equal(o.clients.size,21);
});
test("a missing installation protects active work, permits interrupt and blocks new broken turns",async t=>{
    const {o,r,engines,first,s,turn,trace,update}=fixture(t);
    o.active.set("a","active");fs.rmSync(first.root,{recursive:true});
    r.input(s,turn());assert.match(s.responses.at(-1).error.message,/не отправлена/);
    r.input(s,{id:5,method:"turn/interrupt",params:{threadId:"a",turnId:"active"}});
    assert.equal(trace.at(-1).method,"turn/interrupt");
    update();r.check();assert.equal(r.info.state,"blocked");
    o.fromCodex({id:trace.at(-1).id,result:{}});r.check();assert.equal(engines.length,1);
    o.fromCodex({method:"turn/completed",params:{threadId:"a",turn:{id:"active",status:"interrupted"}}});
    r.check();await r.transition;assert.equal(engines.length,2);assert.equal(trace.filter(m=>m.method==="turn/start").length,0);
});
test("a pending tool, continuity transfer, remote active status or queued message fences cutover",async t=>{
    const {r,o,opts,engines,update}=fixture(t);update();
    o.requests.set(1,{});r.check();assert.equal(r.switching,undefined);o.requests.clear();
    o.memory={moves:new Map([["a",true]]),summaries:new Map()};r.check();assert.equal(r.switching,undefined);o.memory.moves.clear();
    for(const field of ["active","queued"]){
        opts[field]=true;r.next=0;r.check();await r.transition;
        assert.equal(engines.length,1);assert.equal(r.info.state,"waiting");opts[field]=false;
    }
    r.next=0;r.check();await r.transition;assert.equal(engines.length,2);
});
test("concurrent viewers and a disconnected sender cannot duplicate work across cutover",async t=>{
    const {r,o,s,turn,trace,opts,engines,update}=fixture(t);
    let release;opts.pause=new Promise(ok=>release=ok);
    update();r.input(s,turn());
    const b=viewer(o),gone=viewer(o);
    r.input(b,turn());r.input(gone,turn("gone"));o.leave(gone);
    for(let i=0;i<10;i++)r.check();
    release();await r.transition;
    assert.equal(engines.length,2);
    assert.deepEqual(trace.filter(m=>m.method==="turn/start").map(m=>m.pid),[2]);
    assert.match(b.responses.at(-1).error.message,/уже отправлен/);
});
test("unknown outcome on disconnect is never replayed and blocks retirement",async t=>{
    const {r,o,s,trace,turn,update,engines}=fixture(t);
    r.input(s,turn());o.leave(s);update();r.check();
    const b=viewer(o);r.input(b,turn());
    assert.match(b.responses.at(-1).error.message,/уже отправлен/);
    assert.equal(engines.length,1);assert.equal(trace.filter(m=>m.method==="turn/start").length,1);
    o.fromCodex({id:trace[0].id,result:{turn:{id:"t",status:"completed"}}});
    r.check();await r.transition;
    assert.equal(engines.length,2);assert.equal(trace.filter(m=>m.method==="turn/start").length,1);
});
for(const flag of ["fail","different","wrong"]){
    test("failed candidate "+flag+" leaves current server alone and backs off",async t=>{
        const {opts,update,r,engines,file}=fixture(t);opts[flag]=true;update();
        r.check();await r.transition;
        for(let i=0;i<30;i++)r.check();
        assert.equal(engines.length,2);assert.equal(r.current,engines[0]);
        assert.equal(engines[1].stopped,true);assert.equal(r.info.state,"failed");
        assert.doesNotMatch(fs.readFileSync(file+".log","utf8"),/secret|email/i);
    });
}
test("shared reconnect loads notLoaded only once and never submits a message",async()=>{
    const trace=[],o=new Owner(m=>trace.push(m)),s=viewer(o),v=viewer(o);
    const key="x",cwd="C:/work",thread={id:key,cwd,status:{type:"notLoaded"}};
    for(const c of [s,v]){
        c.folders=new Map([[key,{cwd}]]);
        o.fromClient(c,{method:"handoff/attach",id:12,params:{threadId:key,cwd,restore:true}});
    }
    assert.equal(trace.length,1);
    o.fromCodex({id:trace[0].id,result:{thread}});await new Promise(setImmediate);
    assert.deepEqual(trace.map(m=>m.method),["thread/read","thread/resume"]);
    assert.deepEqual(trace[1].params,{threadId:key,excludeTurns:true});
    o.fromCodex({id:trace[1].id,result:{thread:{...thread,status:{type:"idle"}}}});await new Promise(setImmediate);
    for(const c of [s,v])assert.equal(c.responses[0].result.restored,true);
});
test("legacy live record is respected, stale record is elected once and isolated per session/profile",t=>{
    const dir=temp(t),env={LOCALAPPDATA:dir,HANDOFF_SESSION:"3",HANDOFF_PROFILE_HOME:"one"};
    const file=location(env);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    assert.notEqual(file,location({...env,HANDOFF_SESSION:"2"}));
    assert.notEqual(file,location({...env,HANDOFF_PROFILE_HOME:"two"}));
    const legacy={pid:process.pid,pipe:"a".repeat(64),auth:"b".repeat(64)};
    fs.writeFileSync(file,JSON.stringify(legacy));
    const next={...legacy,pipe:"c".repeat(64),runtime:2};
    assert.equal(claim(file,next),false);assert.deepEqual(existing(file),legacy);
    fs.writeFileSync(file,JSON.stringify({...legacy,pid:2147483647}));
    assert.equal(claim(file,next),true);assert.equal(claim(file,legacy),false);assert.deepEqual(existing(file),next);
});
test("launcher refresh repairs changed JS only, leaves config, executable, rollback and other profiles alone",t=>{
    const dir=temp(t),file=stage(dir,{mode:"direct",remotes:[]}),base=path.dirname(file);
    const rollback=path.join(dir,"rollback.json"),router=path.join(base,"router.js");
    fs.writeFileSync(rollback,JSON.stringify({file,old:"old.exe"}));
    const kept=[rollback,file,path.join(base,"config.json"),path.join(base,"runtime.path")].map(f=>[f,fs.readFileSync(f)]);
    fs.writeFileSync(router,"old");fs.unlinkSync(path.join(base,"codexInstall.js"));
    fs.unlinkSync(path.join(base,"rpcLines.js"));
    assert.equal(refreshLauncher(dir,{read:()=>"other.exe"}),false);
    assert.equal(refreshLauncher(dir,{read:()=>file}),true);
    assert.equal(refreshLauncher(dir,{read:()=>file}),false);
    for(const [f,v] of kept)assert.ok(fs.readFileSync(f).equals(v));
    assert.ok(fs.readFileSync(path.join(base,"rpcLines.js")).equals(fs.readFileSync(require.resolve("../profiles/bin/rpc-lines"))));
    for(const name of ["deskRuntime","deskHost","deskVoice","callLog","router","codexInstall","transport"])
        assert.ok(fs.readFileSync(path.join(base,name+".js")).equals(fs.readFileSync(path.join(__dirname,"../lib",name+".js"))));
});
test("health data is finite, expires and contains no account, token or path",t=>{
    const d=temp(t);
    runtimeReport(d,"local",{state:"waiting",cli:"secret",version:"33.1.0",auth:"secret",path:"private"});
    assert.deepEqual(runtimeIssues(d,Date.now()),["codexWaiting"]);
    assert.deepEqual(runtimeIssues(d,Date.now()+121000),[]);
    assert.doesNotMatch(fs.readFileSync(path.join(d,"desk-runtime","local.json"),"utf8"),/secret|private|auth/);
});

test("temporary chats have no persistent queue and remain attached while viewed",async t=>{
    const {opts,update,r,engines,trace,s}=fixture(t);opts.ephemeral=true;update();
    r.check();await r.transition;assert.equal(engines.length,1);assert.equal(r.info.state,"waiting");
    s.chats.clear();r.next=0;r.check();await r.transition;
    assert.equal(engines.length,2);assert.ok(!trace.some(m=>m.method==="thread/queue/list"));
});

test("early app-server crashes back off per binary and session, never indefinitely",t=>{
    const dir=temp(t),file=path.join(dir,"active"),{crashLimit}=require("../lib/deskRuntime");
    const a={identity:"a"},b={identity:"b"};
    for(let i=0;i<3;i++)crashLimit(file,a,true,1000+i);
    assert.ok(crashLimit(file,a,false,2000));
    assert.ok(!crashLimit(file,b,false,2000));
    assert.ok(!crashLimit(file+"-elsewhere",a,false,2000));
    assert.ok(!crashLimit(file,a,false,62000));
});
test("private owner metadata reports the actual binary, health reports only sanitized versions",async t=>{
    const {file,r,update}=fixture(t),next=update();
    r.check();await r.transition;
    const m=JSON.parse(fs.readFileSync(file+".runtime","utf8"));
    assert.equal(m.exe,next.exe);assert.equal(m.version,next.version);assert.equal(m.pid,2);
    assert.equal(m.cli,"0.1.0");assert.ok(!r.info.exe);
});
test("new activity mid-upgrade cancels the candidate, preserves prompts and leaves the original alive",async t=>{
    const {r,o,engines,opts,update,s}=fixture(t);
    let release;opts.pause=new Promise(ok=>release=ok);update();r.check();
    await new Promise(setImmediate);assert.equal(engines.length,2);
    engines[0].receive({method:"item/fileChange/requestApproval",params:{threadId:"a"},id:400});
    release();await r.transition;
    assert.equal(r.current,engines[0]);assert.equal(engines[1].stopped,true);
    assert.equal(s.responses.at(-1).id,400);assert.equal(o.requests.size,1);
});

test("cold start with no complete installation launches nothing",t=>{
    const dir=temp(t),first=install(dir,7);
    fs.unlinkSync(path.join(first.bin,"codex-command-runner.exe"));
    let spawned=0;
    const r=new Runtime(new Owner(()=>{}),{file:path.join(dir,"owner"),env:{},args:[],
        resolve:()=>resolveCodex(first.exe,dir),engine:class {constructor(){spawned++;}}});
    assert.throws(()=>r.start(),/HANDOFF_CODEX/);assert.equal(spawned,0);
});
test("diagnostics identify the affected remote and version without copying raw error or home",t=>{
    const root=temp(t),peer={name:"Test remote",host:"remote",enabled:true};
    const file=stage(root,{mode:"direct",remotes:[peer]});
    fs.writeFileSync(path.join(root,"rollback.json"),JSON.stringify({file}));
    runtimeReport(path.dirname(file),require("../lib/panelRoutes").hostKey(peer),{
        state:"blocked",version:"33.1.1",home:"secret",error:"api-key"});
    const s=require("../lib/health").snapshot({root,cli:file,ext:"fixture",store:path.join(root,"profiles")});
    assert.ok(s.notices.includes("codexBlocked"));
    assert.deepEqual(s.runtimeLabels.codexBlocked,["Test remote · 33.1.1"]);
    assert.doesNotMatch(JSON.stringify(s.runtimeLabels),/api-key|secret/);
});

test("losing the previous directory during a failed cutover never flushes a buffered command to it",async t=>{
    const {opts,update,r,first,s,trace}=fixture(t);
    let release;opts.pause=new Promise(ok=>release=ok);opts.fail=true;
    update();
    r.input(s,{id:8,method:"command/exec",params:{command:["fake"]}});
    await new Promise(setImmediate);fs.rmSync(first.root,{recursive:true});
    release();await r.transition;
    assert.equal(r.info.state,"failed");
    assert.ok(!trace.some(v=>v.method==="command/exec"));
    assert.match(s.responses.at(-1).error.message,/не отправлена/);
});
