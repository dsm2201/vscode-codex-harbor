"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process");
const {createInterface}=require("node:readline");
const {readWindowProfile,waitForProfile,confirmAccount,profileChanges}=require("../lib/deskProfile");
const {inboundProfile}=require("../lib/transport");

function fixture(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"Desk profiles "));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:120}));
    const store=path.join(root,"profiles");
    const save=(file,data)=>{
        const f=path.join(root,file);
        fs.mkdirSync(path.dirname(f),{recursive:true});
        fs.writeFileSync(f,JSON.stringify(data));
    };
    const accounts=["A","B"].map(id=>({id,enabled:true,codexHome:path.join(root,id),email:id+"@example.invalid"}));
    for(const a of accounts)fs.mkdirSync(a.codexHome);
    save("profiles/accounts.json",{accounts});
    save("profiles/selection.json",{accountId:"A"});
    save("ssh-profile.json",{accountId:"A"});
    const started=Date.now()-4000;
    const env=pid=>({CODEX_ACCOUNT_PROFILES_HOST_PID:String(pid),CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:String(started)});
    const select=(pid,id,extra={})=>save("profiles/runtime/host-"+pid+"/host-selection.json",{accountId:id,hostPid:pid,writtenAt:Date.now(),...extra});
    return {root,store,accounts,save,env,select,started,read:pid=>readWindowProfile(store,env(pid))};
}

test("two windows, stale global selection and independent SSH pin",async t=>{
    const f=fixture(t);
    f.select(1,"A");f.select(2,"B");
    assert.equal(f.read(1).id,"A");assert.equal(f.read(2).id,"B");
    f.select(1,"B");f.select(2,"A");
    assert.equal(f.read(1).id,"B");assert.equal(f.read(2).id,"A");
    assert.equal(inboundProfile(f.root,f.store,f.accounts).profile.id,"A");
    assert.equal(f.read(3),undefined);
    f.select(3,"B",{writtenAt:f.started-1});
    await assert.rejects(waitForProfile(()=>f.read(3),1));
    f.select(3,"B",{hostPid:1});assert.equal(f.read(3),undefined);
    f.select(3,"B",{writtenAt:Date.now()+60000});assert.equal(f.read(3),undefined);
    setTimeout(()=>f.select(3,"B"),10);
    assert.equal((await waitForProfile(()=>f.read(3),1000)).id,"B");
    assert.throws(()=>confirmAccount(f.read(3),{email:"a@example.invalid"}));
    assert.throws(()=>confirmAccount(f.read(3),null));
    confirmAccount(f.read(3),{email:"B@example.invalid"});
    f.select(3,"missing");assert.equal(f.read(3),undefined);
    f.select(3,"B");f.accounts[1].enabled=false;
    f.save("profiles/accounts.json",{accounts:f.accounts});
    assert.equal(f.read(3),undefined);
});

test("cancelled or failed migration keeps the original client and shares only one attempt",async()=>{
    const a={id:"A"},b={id:"B"},closed=[];
    let current={profile:a},selected=b,finish,tries=0;
    const changes=profileChanges({read:()=>selected,current:()=>current,idle:()=>true,open:profile=>({profile}),
        prepare:()=>new Promise((resolve,reject)=>{tries++;finish={resolve,reject};}),
        retire:x=>closed.push(x.profile.id),commit:x=>{current=x;}});
    let p=changes.sync();assert.equal(changes.sync(),p);
    selected=a;finish.resolve();await assert.rejects(p);assert.equal(current.profile,a);
    selected=b;p=changes.sync();finish.reject(Error("timeout"));await assert.rejects(p);
    assert.equal(current.profile,a);
    p=changes.sync();finish.resolve();await p;
    assert.equal(current.profile,b);assert.equal(tries,3);assert.deepEqual(closed,["B","B","A"]);
});

test("briefly missing window selection waits without falling back or opening extra clients",async()=>{
    const original={profile:{id:"A"}},next={id:"B"};
    let active=original,target,starts=0;
    const changes=profileChanges({read:()=>target,current:()=>active,idle:()=>true,
        open:profile=>{starts++;return {profile};},prepare:async()=>{},commit:c=>{active=c;},retire:()=>{}});
    assert.equal(changes.sync(true),undefined);
    const p=changes.sync();assert.equal(changes.sync(),p);
    assert.equal(starts,0);
    setTimeout(()=>{target=next;},10);
    await p;
    assert.equal(active.profile,next);assert.equal(starts,1);
    target=undefined;
    await assert.rejects(changes.sync(),/Профиль окна/);
    assert.equal(starts,1);assert.equal(active.profile,next);
});

test("real Desk router keeps a running turn, resumes only metadata and changes account once",{timeout:20000},async t=>{
    const f=fixture(t),dir=path.join(f.root,"versions","candidate");
    f.save("desk-access.json",{requireDefaultDesktop:true});
    f.save("desk-hosts/111.json",{started:f.started});
    f.save("versions/candidate/config.json",{mode:"switcher",remotes:[]});
    f.select(111,"B");
    fs.copyFileSync(require.resolve("../profiles/bin/rpc-lines"),path.join(dir,"rpcLines.js"));
    for(const file of ["run","router","deskRuntime","codexInstall","deskProfile","deskActivity","model","compaction","threadHistory","sessionUsage","continuity","panelRoutes","deskStatus","modelPolicy","deskActions","remoteImages","diagnose"])
        fs.copyFileSync(path.join(__dirname,"../lib/"+file+".js"),path.join(dir,file+".js"));
    fs.writeFileSync(path.join(dir,"transport.js"),[
        'const path=require("node:path");exports.switchRoot=path.resolve(__dirname,"../../profiles");',
        'exports.localDeskProcess=(cfg,home)=>Object.assign(require("node:child_process").spawn(process.execPath,',
        '[path.join(__dirname,"fake.js"),path.basename(home)],{windowsHide:true}),{durable:true});'
    ].join("\n"));
    fs.writeFileSync(path.join(dir,"fake.js"),[
        'const label=process.argv[2],out=m=>console.log(JSON.stringify(m));',
        'require("node:readline").createInterface({input:process.stdin}).on("line",s=>{',
        'const {id,method,params:p}=JSON.parse(s);if(id==null)return;',
        'let result={label};',
        'if(method==="account/read")result.account={email:label+"@example.invalid"};',
        'if(method==="thread/resume")result.thread={id:p.threadId,cwd:"C:/work"};',
        'if(method==="turn/start"){result.turn={id:"t",status:"inProgress"};out({method:"turn/started",params:{threadId:p.threadId,turn:result.turn}});}',
        'if(method==="turn/interrupt")out({method:"turn/completed",params:{threadId:p.threadId,turn:{id:"t"}}});',
        'if(["turn/start","thread/resume"].includes(method))require("node:fs").appendFileSync(require("node:path").join(__dirname,"trace"),JSON.stringify([label,method,p.excludeTurns])+"\\n");',
        'out({id,result});});'
    ].join("\n"));
    const proc=spawn(process.execPath,[path.join(dir,"run.js"),"app-server"],{windowsHide:true,env:{...process.env,...f.env(111),HANDOFF_PREVIEW:"0"}});
    t.after(async()=>{if(proc.exitCode===null){proc.stdin.end();await new Promise(r=>proc.once("exit",r));}});
    const pending=new Map();let seq=0;
    createInterface({input:proc.stdout}).on("line",s=>{const m=JSON.parse(s);pending.get(m.id)?.(m);pending.delete(m.id);});
    function ask(method,params={}){
        return new Promise((resolve,reject)=>{
            const id=++seq,timer=setTimeout(()=>reject(Error("No reply for "+method)),3500);
            pending.set(id,m=>{clearTimeout(timer);resolve(m);});
            proc.stdin.write(JSON.stringify({id,method,params})+"\n");
        });
    }
    const p={threadId:require("node:crypto").randomUUID()};
    assert.equal((await ask("initialize")).result.label,"B");
    assert.equal((await ask("thread/resume",p)).result.label,"B");
    assert.equal(fs.readFileSync(path.join(dir,"desk-routes",p.threadId),"utf8"),"local");
    assert.equal((await ask("turn/start",p)).result.label,"B");
    f.select(111,"A");
    assert.ok((await ask("turn/start",p)).error);
    assert.equal((await ask("turn/interrupt",p)).result.label,"B");
    const switched=await ask("turn/start",p);
    assert.equal(switched.result?.label,"A",JSON.stringify(switched));
    assert.deepEqual(fs.readFileSync(path.join(dir,"trace"),"utf8").trim().split("\n").map(line=>JSON.parse(line)),
        [["B","thread/resume",null],["B","turn/start",null],["A","thread/resume",true],["A","turn/start",null]]);
});
