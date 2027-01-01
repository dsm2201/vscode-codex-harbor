"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process");
const {createInterface}=require("node:readline");
const {randomUUID}=require("node:crypto");
const {setTimeout:sleep}=require("node:timers/promises");
const {save,load}=require("../lib/model");
const {version,newer,candidate}=require("../lib/ownerUpgrade");
const {location}=require("../lib/deskHost");
const {runtimeReport,runtimeIssues}=require("../lib/diagnose");
const {remember,editorChat}=require("../lib/panelRoutes");
const {rpcError}=require("../desk/connections");
function temp(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-version-"));
    if(t)t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
    return dir;
}
test("native remote editor resolves after local home discarded the remote catalog and old pins",t=>{
    const dir=temp(t),id=randomUUID(),host="a".repeat(20),r={host,key:id};
    const local={id,host:"local",cwd:"unrelated"};
    const rows=[{id:"local",data:[local]},{id:host,data:[]}];
    assert.equal(editorChat(dir,rows,id,r).host,host);
    remember(dir,[{id,host}]);
    assert.deepEqual(editorChat(dir,rows,id),{id,host,cwd:"",title:"Чат Codex"});
    assert.equal(rows[1].data.length,0);
    assert.equal(editorChat(dir,rows,id,{...r,host:"local"}),undefined);
    assert.equal(editorChat(dir,rows.slice(0,1),id),undefined);
    assert.equal(editorChat(dir,rows,"../"+id),undefined);
    assert.equal(editorChat(dir,rows,randomUUID()),undefined);
    rows[1].data.push({id,host,cwd:"own"});
    assert.equal(editorChat(dir,rows,id,r).cwd,"own");
});
test("method discovery does not misdiagnose a quota",()=>{
    for(const error of [{code:-32601,message:"account/rateLimits/read"},
        {code:-32602,message:"unknown variant handoff/move, expected account/rateLimits/read"},
        {message:"unknown method handoff/move"}]){
        const e=rpcError(error);
        assert.equal(e.unsupported,true);assert.doesNotMatch(e.message,/лимит/);
    }
    assert.match(rpcError({message:"rate limit exceeded"}).message,/лимит/);
});
test("the relay trusts a newer local edition only, no downgrades or script paths from clients",t=>{
    const root=temp(t),lib=v=>path.join(root,"dsm2201.codex-handoff-"+v,"lib");
    const dir=lib("2.9.9"),next=lib("2.10.0");
    fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(next,{recursive:true});
    const manifest={publisher:"dsm2201",name:"codex-handoff",version:"2.10.0"};
    save(path.resolve(next,"../package.json"),manifest);
    assert.equal(newer("2.9.9","2.10.0"),false);
    assert.equal(newer("2.10.0","2.10.0"),false);
    assert.equal(version(next),"2.10.0");
    assert.equal(candidate(dir,"2.9.9","2.10.0").file,path.join(next,"deskHost.js"));
    assert.equal(candidate(dir,"2.9.9","../bad"),undefined);
    save(path.resolve(next,"../package.json"),{...manifest,publisher:"other"});
    assert.equal(candidate(dir,"2.9.9","2.10.0"),undefined);
});
test("a cloud hint before reload selects only the registered local package for a staged launcher",t=>{
    const root=temp(t),dir=path.join(root,"launcher"),ext=path.join(root,"extensions");
    const id="dsm2201.codex-handoff",v="3.3.0",folder=id+"-"+v;
    const index=path.join(ext,"extensions.json"),p=path.join(ext,folder);
    const file=path.join(p,"lib","deskHost.js");
    const x={identifier:{id},relativeLocation:folder,version:v};
    save(path.join(dir,"launcher.json"),{version:"3.1.0"});
    save(path.join(p,"package.json"),{publisher:"dsm2201",name:"codex-handoff",version:v});
    save(file,{});
    const pick=()=>candidate(dir,"3.1.0",v,ext);
    for(const entries of [[],[x,x],[{...x,version:"3.2.0"}],[{...x,identifier:{id:"other"}}],[{...x,relativeLocation:"../"+folder}]]){
        save(index,entries);
        assert.equal(pick(),undefined);
    }
    save(index,[x]);
    assert.deepEqual(pick(),{file,version:v});
    assert.equal(candidate(dir,"3.1.0",undefined,ext),undefined);
    save(path.join(p,"package.json"),{publisher:"other",name:"codex-handoff",version:v});
    assert.equal(pick(),undefined);
});
test("the update observer only advertises a newer version to a verified owner in this profile",async t=>{
    const {monitor,registration}=require("../lib/ownerStatus");
    const dir=temp(t),env={LOCALAPPDATA:dir,HANDOFF_SESSION:"10",HANDOFF_PROFILE_HOME:path.join(dir,"profile")};
    const file=location(env);
    const record={harbor:"3.1.0",runtime:2,pid:process.pid,pipe:"a".repeat(64),auth:"b".repeat(64)};
    const info={owner:process.pid,harbor:"3.1.0",exe:"private",upgrade:{state:"failed",target:"3.2.0",detail:"secret"}};
    const hints=[],check=monitor(()=>registration(env),async(r,v)=>{hints.push(v);return true;});
    save(file,record);
    save(file+".runtime",{...info,owner:process.pid+1});
    assert.equal(await check("3.2.0"),undefined);
    save(file+".runtime",info);
    assert.equal(registration({...env,HANDOFF_SESSION:"12"}),undefined);
    assert.equal(registration({...env,HANDOFF_PROFILE_HOME:path.join(dir,"other")}),undefined);
    assert.deepEqual(await check("3.1.0"),{version:"3.1.0",state:"failed",target:"3.2.0"});
    await check("3.0.0");
    await check("../other");
    assert.deepEqual(hints,[]);
    await Promise.all([check("3.2.0"),check("3.2.0")]);
    await check("3.2.0");await check("3.3.0");
    assert.deepEqual(hints,["3.2.0","3.3.0"]);
    save(file,{...record,harbor:"3.3.0",pipe:"c".repeat(64)});
    save(file+".runtime",{...info,harbor:"3.3.0"});
    assert.deepEqual(await check("3.3.0"),{version:"3.3.0"});
    assert.equal(hints.length,2);
});
test("window reload requests a version without initializing a second client or sending a command",
    {skip:process.platform!=="win32"},async t=>{
    const {monitor,registration}=require("../lib/ownerStatus");
    const {pipeName}=require("../lib/deskHost");
    const env={LOCALAPPDATA:temp(t),HANDOFF_SESSION:"19",HANDOFF_PROFILE_HOME:"test"};
    const file=location(env),random=()=>require("node:crypto").randomBytes(32).toString("hex");
    const record={harbor:"3.1.0",runtime:2,pid:process.pid,pipe:random(),auth:random()};
    const lines=[];
    const server=require("node:net").createServer(s=>{
        createInterface({input:s}).on("line",line=>{lines.push(line);s.write("READY\n");});
    });
    t.after(()=>server.close());
    await new Promise((ok,fail)=>server.once("error",fail).listen(pipeName(record.pipe),ok));
    save(file,record);save(file+".runtime",{owner:process.pid,harbor:record.harbor});
    const check=monitor(()=>registration(env));
    await check("3.2.0");await check("3.2.0");
    assert.deepEqual(lines,[record.auth+" 3.2.0"]);
});
test("the owner cannot cut over during approval, migration, journal flush or auto-archive grace",()=>{
    const {free}=require("../lib/ownerUpgrade"),{Owner}=require("../lib/deskHost");
    const o=new Owner(assert.fail);
    o.started=true;o.runtime={current:{},queue:[]};
    assert.ok(free(o));
    for(const obj of [o.requests,o.jobs,o.external,o.restoring,o.active]){
        obj.set("key",{});assert.equal(free(o),false);obj.clear();
    }
    o.migration={operations:new Map([["pending",{}]])};
    assert.equal(free(o),false);o.migration.operations.clear();
    const row={timer:true};
    o.memory={rows:new Map([["id",row]]),recent:new WeakMap(),moves:new Map(),summaries:new Map()};
    assert.equal(free(o),false);
    delete row.timer;
    o.memory.recent.set(row,{at:Date.now()});assert.equal(free(o),false);
    o.memory.recent.set(row,{at:Date.now()-120001});assert.ok(free(o));
});
test("health distinguishes owner update from Codex binary and retains no raw details",t=>{
    const dir=temp(t);
    for(const state of ["failed","waiting"]){
        runtimeReport(dir,"local",{state:"ready",version:"42.1.1",harbor:"2.8.0",upgrade:{state,target:"2.9.0",text:"private"}});
        const list=[];
        assert.deepEqual(runtimeIssues(dir,Date.now(),(...r)=>list.push(r)),[state==="failed"?"harborFailed":"harborWaiting"]);
        assert.equal(list[0][2],"2.8.0 → 2.9.0");
        assert.doesNotMatch(fs.readFileSync(path.join(dir,"desk-runtime/local.json"),"utf8"),/private/);
    }
    runtimeReport(dir,"local",{state:"ready",harbor:"2.9.0"});
    assert.deepEqual(runtimeIssues(dir,Date.now()),[]);
});
test("startup notification checks the same account twice while a real change, a request or a turn prevents cutover",async()=>{
    const {Runtime,accountKey}=require("../lib/deskRuntime");
    const {preflight}=require("../lib/ownerUpgrade");
    const {createHash}=require("node:crypto");
    const original={account:{id:"initial",type:"chatgpt"}};
    const announced={method:"account/updated",params:{authMode:"chatgpt"}};
    async function check({notice=announced,initial=original,first=initial,second=initial,late}={}){
        let reads=0;
        class Candidate {
            constructor(install,args,env,receive){this.install=install;this.event=m=>receive(this,m);}
            send(m){assert.equal(m.method,"initialized");}
            async call(method,p){
                if(method==="initialize")return {};
                assert.equal(method,"account/read");
                assert.deepEqual(p,{refreshToken:false});
                const m=++reads===1?notice:late;
                if(m)this.event(m);
                return reads===1?first:second;
            }
        }
        const data={account:createHash("sha256").update(accountKey(initial)).digest("hex"),init:{},chats:[],seen:[],finished:[]};
        const o={busy:false},rt=o.runtime=new Runtime(o,{env:{},engine:Candidate,resolve:()=>({identity:"stable"})});
        rt.standby=true;rt.current=rt.open(rt.resolve());
        await preflight(o,data);
        assert.equal(o.started,true);
        return reads;
    }
    assert.equal(await check(),2);
    assert.equal(await check({notice:null}),1);
    const changed={account:{id:"changed",type:"chatgpt"}};
    for(const config of [{first:changed},{second:changed},{initial:{account:{type:"chatgpt"}}}])
        await assert.rejects(check(config),/profile/);
    for(const notice of [{method:"account/updated",params:{authMode:null}},{method:"turn/started"},
        {...announced,id:1},{id:2,method:"item/tool/requestUserInput"}])
        await assert.rejects(check({notice}),/changed/);
    await assert.rejects(check({late:announced}),/changed/);
});
async function until(fn,label){
    for(let i=0;i<100;i++){if(fn())return;await sleep(100);}
    assert.fail(label);
}
async function fixture(t){
    const dir=temp(),session=randomUUID();
    const env={...process.env,HANDOFF_SESSION:"51",LOCALAPPDATA:dir,HANDOFF_PROFILE_HOME:"",HANDOFF_CODEX:process.execPath,TEST_CHAT:session};
    const file=location(env);
    const proxy=path.join(dir,"deskHost.js"),engine=path.join(dir,"engine.js");
    for(const file of fs.readdirSync(path.resolve(__dirname,"../lib")).filter(f=>f.endsWith(".js")))
        fs.copyFileSync(path.resolve(__dirname,"../lib",file),path.join(dir,file));
    fs.copyFileSync(require.resolve("../profiles/bin/rpc-lines"),path.join(dir,"rpcLines.js"));
    fs.writeFileSync(proxy,fs.readFileSync(proxy,"utf8")
        .replace('const args=["app-server"];',"const args=["+JSON.stringify(engine)+"];")
        .replace("last<90000","last<1600").replace("},3000);","},125);"));
    const lib=path.join(dir,"ownerUpgrade.js");
    fs.writeFileSync(lib,fs.readFileSync(lib,"utf8").replace("Date.now()+10000","Date.now()+150").replace("busy?5000","busy?200"));
    fs.writeFileSync(path.join(dir,"codexInstall.js"),[
        'const test={exe:process.execPath,identity:"fixture",version:"0.1.1",missing:[]};',
        'exports.inspect=exports.resolveCodex=()=>test; exports.cliVersion=async()=>"0.1.1";'
    ].join("\n"));
    fs.writeFileSync(engine,[
        'const fs=require("node:fs"),name=n=>require("node:path").join(__dirname,n);',
        'const thread={id:process.env.TEST_CHAT,cwd:__dirname,status:{type:"idle"}};',
        'const old=!fs.existsSync(name("initial"));fs.writeFileSync(name("initial"),"1");',
        'const send=m=>console.log(JSON.stringify(m));',
        'require("readline").createInterface({input:process.stdin}).on("line",line=>{',
        'const {id,method}=JSON.parse(line);if(!id)return;',
        'const account={id:!old&&fs.existsSync(name("wrong"))?"other":"original"};',
        'if(!old&&method==="initialize")send({method:"account/updated",params:{authMode:"chatgpt"}});',
        'if(method==="test/finish")send({method:"turn/completed",params:{threadId:thread.id,turn:{id:"t1",status:"completed"}}});',
        'if(method==="turn/start")fs.appendFileSync(name("turns"),"x");',
        'const result=method==="thread/queue/list"?{data:fs.existsSync(name("queue"))?[1]:[]}:',
        'method==="thread/loaded/list"?{data:[thread.id]}:method==="account/read"?{account}:',
        'method==="turn/start"?{turn:{id:"t1",status:"inProgress"}}:{ok:true,thread};send({id,result});',
        '});'
    ].join("\n"));
    const children=[],stamp=v=>save(path.join(dir,"launcher.json"),{version:v});
    stamp("3.1.0");
    const active=()=>load(file,null);
    t.after(async()=>{
        for(const c of children)if(c.exitCode===null)c.stdin.end();
        await until(()=>!fs.existsSync(file),"idle test owner released");
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    });
    async function client(name="test"){
        const c=spawn(process.execPath,[proxy],{cwd:dir,env,windowsHide:true});
        children.push(c);
        const iter=createInterface({input:c.stdout})[Symbol.asyncIterator]();
        let serial=0;
        const ask=async(method,params={})=>{
            const id=++serial;
            c.stdin.write(JSON.stringify({id,method,params})+"\n");
            for(;;){
                const m=await iter.next();assert.ok(!m.done,"unexpected disconnect during "+method);
                const reply=JSON.parse(m.value);
                if(reply.id===id)return reply;
            }
        };
        assert.ok((await ask("initialize",{clientInfo:{name}})).result.ok);
        c.stdin.write('{"method":"initialized"}\n');
        await ask("thread/resume",{threadId:session});
        return ask;
    }
    const log=()=>fs.readFileSync(file+".log","utf8");
    const status=()=>require("../lib/ownerStatus").registration(env)?.status;
    return {client,active,log,stamp,dir,session,children,status};
}
test("mobile release checks other clients and pending queue before an idle owner closes",
    {skip:process.platform!=="win32",timeout:22000},async t=>{
    const {client,active,children,dir}=await fixture(t);
    const phone=await client("handoff_desk"),editor=await client();
    assert.ok((await editor("handoff/release")).error);
    assert.equal((await phone("handoff/release")).result.state,"shared");
    children[1].stdin.end();
    await until(()=>children[1].exitCode!==null,"editor disconnected");
    fs.writeFileSync(path.join(dir,"queue"),"1");
    assert.equal((await phone("handoff/release")).result.state,"busy");
    fs.unlinkSync(path.join(dir,"queue"));
    assert.equal((await phone("handoff/release")).result.state,"idle");
    assert.ok(active());
    children[0].stdin.end();
    await until(()=>!active(),"mobile owner released");
});
test("first update from an unversioned runtime 2 owner waits for all clients to release the pipe",
    {skip:process.platform!=="win32",timeout:22000},async t=>{
    const {client,active,stamp,children,session}=await fixture(t);
    stamp(null);
    const a=await client(),old=active();
    assert.equal(old.runtime,2);assert.equal(old.harbor,undefined);
    await a("turn/start",{threadId:session,clientUserMessageId:"first",input:[]});
    stamp("3.1.0");
    const b=await client();
    assert.deepEqual((await b("handoff/runtime")).result,{state:"legacy",pid:old.pid});
    await b("test/finish");
    children[1].stdin.end();await sleep(1900);
    assert.equal(active().pid,old.pid);
    children[0].stdin.end();
    await until(()=>!active(),"legacy owner released");
    const c=await client();
    assert.equal((await c("handoff/runtime")).result.harbor,"3.1.0");
    assert.notEqual(active().pid,old.pid);
});
test("two connected proxies switch once after the last turn and queue, keeping the duplicate guard",
    {skip:process.platform!=="win32",timeout:35000},async t=>{
    const {dir,session,client,stamp,active,log,children,status}=await fixture(t);
    const [a,b]=await Promise.all([client(),client()]);
    const old=active(),params={threadId:session,clientUserMessageId:"unique",input:[]};
    assert.equal(old.harbor,"3.1.0");
    assert.equal((await a("turn/start",params)).result.turn.id,"t1");
    fs.writeFileSync(path.join(dir,"queue"),"1");stamp("3.2.0");
    await until(()=>log().includes('"state":"waiting"'),"wait for turn");
    await until(()=>status()?.state==="waiting","pending version is visible during the turn");
    assert.equal(active().pid,old.pid);
    await b("test/finish");await sleep(650);
    assert.equal(active().pid,old.pid);
    fs.unlinkSync(path.join(dir,"queue"));
    await until(()=>active()?.harbor==="3.2.0","handover to tested standby");
    const next=active();
    assert.notEqual(next.pid,old.pid);
    await until(()=>children.every(c=>c.exitCode!==null),"both old pipes close");
    const [c,d]=await Promise.all([client(),client()]);
    assert.equal((await c("handoff/runtime")).result.harbor,"3.2.0");
    assert.deepEqual(status(),{version:"3.2.0"});
    assert.match((await d("turn/start",params)).error.message,/уже отправлен/);
    assert.equal(fs.readFileSync(path.join(dir,"turns"),"utf8"),"x");
    await sleep(350);assert.deepEqual(active(),next);
    assert.equal((log().match(/"state":"replaced"/g)||[]).length,1);
});
test("wrong standby account keeps the old owner, profile, and both sockets with a cooldown",
    {skip:process.platform!=="win32",timeout:22000},async t=>{
    const {dir,client,active,stamp,log,status}=await fixture(t);
    const a=await client(),old=active();
    fs.writeFileSync(path.join(dir,"wrong"),"1");stamp("3.2.0");
    await until(()=>log().includes('"state":"failed"'),"standby rejected");
    await until(()=>status()?.state==="failed","previous version remains visible");
    assert.match(log(),/"stage":"profile"/);
    const b=await client();
    // Let several ticks of the accelerated upgrade monitor elapse. A proxy
    // requesting the same version must preserve the owner's cooldown.
    await new Promise(resolve=>setTimeout(resolve,480));
    assert.equal(log().split('"state":"failed"').length-1,1);
    for(const ask of [a,b]){
        const info=(await ask("handoff/runtime")).result;
        assert.equal(info.harbor,"3.1.0");assert.equal(info.upgrade.state,"failed");
    }
    assert.deepEqual(active(),old);
    assert.doesNotMatch(log(),/original|other|\.js|auth/);
});
