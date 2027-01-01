"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process");
const {createInterface}=require("node:readline");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
function prepareRouter(dir,config){
    // Exercise production staging when a build is available. The RPC fixture
    // itself only runs JS and should work immediately after a clean clone.
    if(fs.existsSync(path.resolve(__dirname,"../assets/CodexHandoff.exe"))){
        return path.dirname(require("../lib/setup").stage(dir,config));
    }
    fs.copyFileSync(require.resolve("../profiles/bin/rpc-lines"),path.join(dir,"rpcLines.js"));
    for(const file of ["modelPolicy.js","moveHost.js","moveFiles.js","moveHistory.js","remoteWorkspace.js","transport.js","skillRoutes.js","chatProjects.js","chatDirectory.js","windowUpdate.js","ownerUpgrade.js","deskVoice.js","callLog.js","exchange.js","outcomes.js","deskFeed.js","deskRuntime.js","codexInstall.js","run.js","router.js","panelRoutes.js","model.js","deskHost.js","compaction.js","threadHistory.js","sessionUsage.js","continuity.js","deskActivity.js","deskStatus.js","deskProfile.js","deskActions.js","remoteImages.js","diagnose.js"]){
        fs.copyFileSync(path.resolve(__dirname,"../lib",file),path.join(dir,file));
    }
    fs.writeFileSync(path.join(dir,"config.json"),JSON.stringify(config));
    return dir;
}
function harness(t,auto=false){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"Handoff rpc "));
    const runtime=prepareRouter(dir,{mode:"direct",remotes:[{host:"work",name:"Рабочий"},{host:"off",name:"Спит"}]});
    fs.writeFileSync(path.join(runtime,"transport.js"),[
        'const {spawn}=require("node:child_process");',
        'const start=label=>Object.assign(spawn(process.execPath,[require("node:path").join(__dirname,"fake.js"),label],{windowsHide:true}),{durable:label==="Рабочий"});',
        'exports.localProcess=()=>Object.assign(start("local"),{recoverPage:async({params,current})=>current()?{label:"recovered",params}:null});exports.remoteProcess=p=>start(p.name);'
    ].join("\n"));
    if(auto==="catalog"){
        const router=path.join(runtime,"router.js");
        fs.writeFileSync(router,fs.readFileSync(router,"utf8").replace("setTimeout(check,90000)","setTimeout(check,350)"));
    }
    if(auto==="legacy"){
        const router=path.join(runtime,"router.js");
        fs.writeFileSync(router,fs.readFileSync(router,"utf8")
            .replace("monitorRuntime(host),20000","monitorRuntime(host),350")
            .replace("Date.now()+98000","Date.now()+150").replace("8300*2**attempt","40*2**attempt"));
        fs.writeFileSync(path.join(runtime,"old-owner"),"legacy");
    }
    fs.writeFileSync(path.join(runtime,"fake.js"),[
        'const label=process.argv[2];if(label==="Спит")process.exit(1);',
        'const tell=m=>console.log(JSON.stringify(m));',
        'require("node:readline").createInterface({input:process.stdin}).on("line",s=>{',
        'const {id,method,params:p,result}=JSON.parse(s);if(id==null)return;',
        'const fs=require("node:fs"),path=require("node:path");',
        'const flag=name=>path.join(__dirname,name);',
        'if(label==="Рабочий"&&method==="initialize")fs.appendFileSync(flag("starts"),"x");',
        'if(label==="Рабочий"&&fs.existsSync(flag("old-owner"))){',
        ' const first=fs.readFileSync(flag("old-owner"),"utf8")==="legacy";',
        ' if(method==="handoff/runtime")return tell({id,result:{state:first?"legacy":"ready",pid:101}});',
        ' if(method==="thread/loaded/list"){fs.writeFileSync(flag("old-owner"),"new");return tell({id,result:{data:[]}});}',
        ' if(!first){',
        '   fs.appendFileSync(flag("migration"),JSON.stringify({method,p})+"\\n");',
        '   if(method==="thread/read")return tell({id,result:{thread:{id:p.threadId,cwd:label,status:{type:"notLoaded"}}}});',
        '   if(method==="handoff/attach")return tell({id,result:{protocol:1,active:null}});',
        '   if(method==="thread/resume")return tell({id,result:{thread:{id:p.threadId,cwd:label,status:{type:"idle"}}}});',
        ' }',
        '}',
        'if(label==="Рабочий"&&method&&fs.existsSync(flag("lose-"+method.replaceAll("/","-")))){',
        ' const file=flag("lose-"+method.replaceAll("/","-"));fs.unlinkSync(file);fs.appendFileSync(flag("drops"),method+" ");process.exit(1);}',
        'if(method==="thread/items/list"&&p.cursor==="lost-page")return setTimeout(()=>tell({id,result:{label:"late"}}),3200);',
        'if(method==="thread/turns/list"||method==="thread/items/list")return tell({id,result:{label,params:p,nextCursor:"older",data:[]}});',
        'if(method==="thread/resume"&&p.initialTurnsPage)return tell({id,result:{thread:{id:p.threadId,cwd:label},initialTurnsPage:{data:[],nextCursor:"older"},params:p}});',
        'if(!method&&id===0)return tell({method:"serverRequest/resolved",params:{threadId:question,requestId:id}});',
        'if(!method)return tell({method:"ack",params:{threadId:label,id,answer:result}});',
        'if(method==="test/approval"){global.question=p.threadId;tell({id:0,method:"item/fileChange/requestApproval",params:{threadId:p.threadId,turnId:"turn"}});}',
        'if(method==="thread/list")return tell({id,result:{data:[{id:p.searchTerm||label+(p.cursor?"2":""),cwd:label,name:"Чат",updatedAt:2}],nextCursor:(!p.cursor&&label!=="local")?"token":null}});',
        'if(method==="model/list")return tell({id,result:{data:[{model:label==="local"?"local-model":"desktop",supportedReasoningEfforts:[{reasoningEffort:"high"}]}]}});',
        'if(method==="handoff/watch"){if(p.threshold!==0||p.compactAt!==80)throw Error("legacy trigger");tell({id,result:{ok:true,compaction:{count:1,streak:0,history:[]}}});',
        'tell({method:"handoff/progress",params:{threadId:p.threadId,state:"context",compaction:{count:2,streak:0,history:[{before:93,after:14,ignore:"private"}]}}});',
        'const n=flag("handoff-next");if(fs.existsSync(n))tell({method:"handoff/progress",params:{threadId:p.threadId,state:"ready",next:fs.readFileSync(n,"utf8")}});return;}',
        'if(method==="thread/read")return tell({id,result:{thread:{id:p.threadId,cwd:label}}});',
        'if(method==="thread/resume"&&p.delay){global.late=()=>tell({id,result:{thread:{id:p.threadId,cwd:label,status:{type:"active",activeFlags:["waitingOnApproval"]}}}});return;}',
        'if(method==="thread/unsubscribe"&&global.late){tell({id,result:{status:"unsubscribed"}});global.late();global.late=null;return;}',
        'if(method==="turn/start"&&p.clientUserMessageId==="phrase"){',
        ' tell({id,result:{turn:{id:"requested",status:"inProgress"}}});',
        ' return setTimeout(()=>tell({method:"turn/completed",params:{threadId:p.threadId,turn:{id:"requested",status:"completed"}}}),1400);}',
        'if(method==="turn/start")tell({id:42,method:"request",params:{threadId:p.threadId}});',
        'tell({id,result:{label,cwd:p?.cwd,model:p?.model,effort:p?.effort}});});'
    ].join("\n"));
    if(auto){
        const root=path.resolve(runtime,"../..");
        assert.equal(root,dir);
        const {save}=require("../lib/model");
        save(path.join(root,"desk-access.json"),{requireDefaultDesktop:true});
        save(path.join(root,"desk-hosts",process.pid+".json"),{started:Date.now()-process.uptime()*1000,threshold:80});
    }
    const child=spawn(process.execPath,[path.join(runtime,"run.js"),"app-server"],{windowsHide:true,env:{...process.env,
        CODEX_ACCOUNT_PROFILES_HOST_PID:String(process.pid),CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:String(Date.now()-process.uptime()*1000)}});
    const pending=[],messages=[];
    const lines=createInterface({input:child.stdout});
    lines.on("line",s=>pending.length?pending.shift()(JSON.parse(s)):messages.push(JSON.parse(s)));
    const next=()=>messages.length?Promise.resolve(messages.shift()):new Promise(resolve=>pending.push(resolve));
    const send=m=>child.stdin.write(JSON.stringify(m)+"\n");
    t.after(async()=>{
        if(child.exitCode==null)await new Promise(r=>{child.on("exit",r);child.stdin.end();});
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120});
    });
    let count=0;
    async function rpc(method,params={}) {
        send({method,id:++count,params});
        const m=await next();
        assert.equal(m.id,count);
        return m.result;
    }
    return {send,next,rpc,runtime};
}
test("a legacy reader may recover one lost local page, late original reply is ignored",{timeout:12000},async t=>{
    const {rpc}=harness(t);
    await rpc("initialize",{clientInfo:{name:"history",version:"1"}});
    const params={threadId:"chat",cursor:"lost-page"};
    assert.deepEqual(await rpc("thread/items/list",params),{label:"recovered",params});
    await new Promise(resolve=>setTimeout(resolve,1100));
    assert.equal((await rpc("thread/items/list",{threadId:"chat"})).label,"local");
});
test("local history: preserve Unicode separators in JSON between readline clients",{timeout:9000},async t=>{
    const {rpc}=harness(t);
    await rpc("initialize",{clientInfo:{name:"history",version:"1"}});
    const cursor="что\u2028внутри\u2029строки\\u2028";
    const result=await rpc("thread/items/list",{threadId:"chat",cursor});
    assert.equal(result.params.cursor,cursor);
    assert.equal((await rpc("thread/turns/list",{threadId:"chat"})).nextCursor,"older");
});
test("the originating window stages a move by device id only after a confirmed native answer",{
    timeout:12000,skip:!fs.existsSync(path.resolve(__dirname,"../assets/CodexHandoff.exe"))},async t=>{
    const {runtime,rpc}=harness(t,true);
    const {remember,hostKey}=require("../lib/panelRoutes");
    const {readActivity}=require("../lib/deskActivity");
    const host=hostKey({host:"work"}),id=require("node:crypto").randomUUID();
    remember(runtime,[{id,host}]);
    await rpc("initialize");
    await rpc("thread/resume",{threadId:id});
    const phrase="Перенеси этот чат на Спит!";
    await rpc("turn/start",{threadId:id,clientUserMessageId:"phrase",input:[{type:"text",text:phrase}]});
    const get=()=>readActivity(runtime).get(id);
    for(let i=0;i<30&&!get()?.move;i++)await new Promise(r=>setTimeout(r,60));
    assert.equal(get().move.completed,false);
    for(let i=0;i<50&&!get().move.completed;i++)await new Promise(r=>setTimeout(r,80));
    assert.equal(get().move.completed,true);
    assert.equal(get().move.target,hostKey({host:"off"}));
    assert.equal(get().move.turn,"requested");
    assert.ok(!JSON.stringify(get()).includes(phrase));
});
test("verified remote successor inherits original device, choice and scoped activity without leaking control data",{
    timeout:12000,skip:!fs.existsSync(path.resolve(__dirname,"../assets/CodexHandoff.exe"))},async t=>{
    const {runtime,rpc}=harness(t,true);
    const {remember,reader,hostKey}=require("../lib/panelRoutes");
    const {setChoice,getChoice}=require("../lib/deskStatus");
    const {readActivity}=require("../lib/deskActivity");
    const peer={host:"work"},host=hostKey(peer),id=require("node:crypto").randomUUID(),next=require("node:crypto").randomUUID();
    remember(runtime,[{id,host}]);fs.writeFileSync(path.join(runtime,"handoff-next"),next);
    setChoice(runtime,host,id,{model:"desktop",effort:"high"});
    await rpc("initialize");
    await rpc("thread/resume",{threadId:id,initialTurnsPage:{itemsView:"full",limit:1,sortDirection:"desc"}});
    for(let i=0;i<30&&!readActivity(runtime).get(id)?.next;i++)await new Promise(r=>setTimeout(r,90));
    const r=readActivity(runtime).get(id);
    assert.equal(r?.next,next);assert.equal(r.host,host);
    assert.equal(r.compaction.count,2);
    assert.deepEqual(r.compaction.history,[{before:93,after:14}]);
    assert.equal(reader(runtime,[peer]).panelHost(next),1);
    assert.equal(getChoice(runtime,host,next).model,"desktop");
    assert.equal((await rpc("thread/read",{threadId:next})).thread.cwd,"Рабочий");
});
test("remote newest page is small and retains the cursor and detail, local and older reads stay unchanged",{timeout:15000},async t=>{
    const {rpc,runtime}=harness(t);
    const {remember,hostKey}=require("../lib/panelRoutes");
    const id=require("node:crypto").randomUUID();
    remember(runtime,[{id,host:hostKey({host:"work"})}]);
    await rpc("initialize");
    const page={itemsView:"full",limit:5,sortDirection:"desc"};
    const resumed=await rpc("thread/resume",{threadId:id,excludeTurns:true,initialTurnsPage:page});
    assert.deepEqual(resumed.params.initialTurnsPage,{...page,limit:1});
    assert.equal(resumed.params.excludeTurns,true);
    assert.equal(resumed.initialTurnsPage.nextCursor,"older");
    const params={...page,threadId:id,cursor:null};
    const first=await rpc("thread/turns/list",params);
    assert.deepEqual(first.params,{...params,limit:1});
    for(const options of [{cursor:first.nextCursor},{sortDirection:"asc"},{itemsView:"notLoaded"},{threadId:"local"}]){
        const p={...params,...options};
        assert.deepEqual((await rpc("thread/turns/list",p)).params,p);
    }
    assert.deepEqual((await rpc("thread/items/list",params)).params,params);
});
test("a dropped pinned open or page recovers without resending a turn",{timeout:15000},async t=>{
    const {rpc,runtime,send,next}=harness(t);
    const {remember,hostKey}=require("../lib/panelRoutes");
    const id=require("node:crypto").randomUUID();
    remember(runtime,[{id,host:hostKey({host:"work"})}]);
    const lose=method=>fs.writeFileSync(path.join(runtime,"lose-"+method.replaceAll("/","-")),"");
    await rpc("initialize");
    lose("thread/read");
    const params={threadId:id,initialTurnsPage:{itemsView:"full",limit:5,sortDirection:"desc"}};
    assert.equal((await rpc("thread/resume",params)).thread.cwd,"Рабочий");
    lose("thread/turns/list");
    const page=await rpc("thread/turns/list",{threadId:id,cursor:"older"});
    assert.equal(page.label,"Рабочий");
    assert.equal(page.params.cursor,"older");
    for(const method of ["turn/start","thread/resume"]){
        lose(method);
        send({method,id:123,params:{threadId:id}});
        const reply=await next();
        assert.equal(reply.id,123);
        assert.equal(reply.error?.code,-32000);
    }
    assert.equal(fs.readFileSync(path.join(runtime,"drops"),"utf8"),"thread/read thread/turns/list turn/start thread/resume ");
});
test("native confirmation persists until a manual answer and the client receives its own resolved id",{timeout:15000},async t=>{
    const {rpc,send,next,runtime}=harness(t);
    const {readActions}=require("../lib/deskActions");
    const {remember,hostKey}=require("../lib/panelRoutes");
    const threadId="33333333-aaaa-bbbb-cccc-dddddddddddd",host=hostKey({host:"work"});
    remember(runtime,[{id:threadId,host}]);
    await rpc("initialize");
    send({id:500,method:"test/approval",params:{threadId}});
    const prompt=await next();
    assert.equal(prompt.method,"item/fileChange/requestApproval");
    assert.equal((await next()).id,500);
    assert.equal(readActions(runtime)[0].host,host);
    await new Promise(resolve=>setTimeout(resolve,45));
    assert.equal(readActions(runtime).length,1);
    send({id:prompt.id,result:{decision:"decline"}});
    const m=await next();
    assert.deepEqual(m,{method:"serverRequest/resolved",params:{threadId,requestId:prompt.id}});
    assert.equal(readActions(runtime).length,0);
});
test("a stale native approval cannot answer the prompt after reopening",{timeout:15000},async t=>{
    const {rpc,send,next,runtime}=harness(t);
    const {readActions}=require("../lib/deskActions");
    const params={threadId:require("node:crypto").randomUUID()};
    await rpc("initialize");
    async function prompt(){
        send({method:"test/approval",id:601,params});
        const q=await next();
        assert.equal((await next()).id,601);
        return q.id;
    }
    const first=await prompt();
    assert.equal(readActions(runtime).length,1);
    await rpc("thread/unsubscribe",params);
    assert.equal(readActions(runtime).length,0);
    const second=await prompt();
    assert.notEqual(first,second);
    send({id:first,result:{decision:"accept"}});
    await rpc("thread/read",params);
    assert.equal(readActions(runtime).length,1);
    send({id:second,result:{decision:"decline"}});
    assert.equal((await next()).params.requestId,second);
    assert.equal(readActions(runtime).length,0);
});
test("the model override applies only to its own pinned thread, not to the native menu or neighbouring chat",{timeout:15000},async t=>{
    const {rpc,send,next,runtime}=harness(t);
    const {remember,hostKey}=require("../lib/panelRoutes");
    const {setChoice}=require("../lib/deskStatus");
    const a=require("node:crypto").randomUUID(),b=require("node:crypto").randomUUID();
    const host=hostKey({host:"work",name:"Рабочий"});
    remember(runtime,[{host,id:a},{host,id:b}]);
    setChoice(runtime,host,a,{model:"desktop",effort:"high"});
    await rpc("initialize");
    assert.equal((await rpc("account/read")).label,"local");
    assert.equal((await rpc("model/list",{threadId:a})).data[0].model,"desktop");
    send({id:201,method:"turn/start",params:{threadId:a,model:"local-model",cwd:"wrong"}});
    assert.equal((await next()).method,"request");
    const reply=await next();
    assert.equal(reply.id,201);
    assert.deepEqual(reply.result,{model:"desktop",effort:"high",label:"Рабочий",cwd:"Рабочий"});
    send({id:202,method:"turn/start",params:{threadId:b,model:"local-model",cwd:"wrong"}});
    const rejected=await next();
    assert.equal(rejected.id,202);
    assert.match(rejected.error.message,/модель недоступна/);
    assert.equal((await rpc("model/list")).data[0].model,"local-model");
});
test("a delayed resume result cannot re-create the action badge after closing", {timeout:15000},async t=>{
    const {rpc,send,next,runtime}=harness(t);
    const {readActions}=require("../lib/deskActions");
    const params={threadId:require("node:crypto").randomUUID()};
    await rpc("initialize");
    send({id:900,method:"thread/resume",params:{...params,delay:true}});
    assert.equal((await rpc("thread/unsubscribe",params)).status,"unsubscribed");
    assert.equal((await next()).id,900);
    assert.deepEqual(readActions(runtime),[]);
});
test("refreshing the history must not replace a pinned remote chat with a local copy",{timeout:15000},async t=>{
    const {rpc,runtime}=harness(t);
    const {remember,hostKey}=require("../lib/panelRoutes");
    const id=require("node:crypto").randomUUID();
    remember(runtime,[{id,host:hostKey({host:"work"})}]);
    await rpc("initialize");
    const page=await rpc("thread/list",{searchTerm:id});
    assert.deepEqual(page.data.map(r=>r.cwd),["Рабочий"]);
    assert.equal((await rpc("thread/read",{threadId:id})).thread.cwd,"Рабочий");
    const other=require("node:crypto").randomUUID();
    remember(runtime,[{id:other,host:hostKey({host:"off"})}]);
    assert.deepEqual((await rpc("thread/list",{searchTerm:other})).data,[]);
    assert.equal((await rpc("thread/unsubscribe",{threadId:other})).status,"unsubscribed");
});
test("Offline peer, native list, independent pagination, cwd and approval roundtrip",{timeout:15000},async t=>{
    const {rpc,send,next}=harness(t);
    assert.equal((await rpc("initialize")).label,"local");
    const page=await rpc("thread/list",{cwd:"local"});
    assert.deepEqual(page.data.map(r=>r.name),["Чат","Чат · Рабочий"]);
    assert.ok(page.nextCursor);
    const page2=await rpc("thread/list",{cursor:page.nextCursor});
    assert.equal(page2.nextCursor,null);assert.equal(page2.data[0].id,"Рабочий2");
    const remote=await rpc("thread/resume",{threadId:"Рабочий",cwd:"bad"});
    assert.equal(remote.label,"Рабочий");assert.equal(remote.cwd,undefined);
    assert.equal((await rpc("getConversationSummary",{conversationId:"Рабочий"})).label,"Рабочий");
    assert.equal((await rpc("thread/start")).label,"local");
    send({id:100,method:"turn/start",params:{threadId:"Рабочий",cwd:"bad"}});
    const approval=await next();
    assert.match(approval.id,/^handoff-approval:/);
    assert.equal((await next()).result.cwd,"Рабочий");
    send({id:approval.id,result:"decline"});
    const ack=await next();
    assert.equal(ack.params.id,42);assert.equal(ack.params.answer,"decline");
    assert.equal(ack.params.threadId,"Рабочий");
});

test("legacy remote drains while idle, router restores the pinned chat without sending any turns",{
    timeout:10000,skip:!fs.existsSync(path.resolve(__dirname,"../assets/CodexHandoff.exe"))},async t=>{
    const {runtime,rpc}=harness(t,"legacy"),{remember,hostKey}=require("../lib/panelRoutes");
    const id=require("node:crypto").randomUUID(),host=hostKey({host:"work"});
    remember(runtime,[{id,host}]);
    await rpc("initialize");
    await rpc("thread/resume",{threadId:id,initialTurnsPage:{itemsView:"full",limit:1,sortDirection:"desc"}});
    const trace=path.join(runtime,"migration");
    for(let i=0;i<60;i++){
        await new Promise(resolve=>setTimeout(resolve,70));
        if(fs.existsSync(trace)&&fs.readFileSync(trace,"utf8").includes("handoff/watch"))break;
    }
    const rows=fs.readFileSync(trace,"utf8").trim().split("\n").map(v=>JSON.parse(v));
    assert.deepEqual(rows.filter(v=>v.method==="thread/resume").map(v=>v.p),[{threadId:id,excludeTurns:true}]);
    assert.ok(rows.some(v=>v.method==="handoff/watch"&&v.p.threadId===id));
    assert.ok(!rows.some(v=>v.method==="turn/start"||v.method==="thread/queue/add"));
});

test("idle remote catalog closes its own proxy, revalidates the old route and retains an open tab",{timeout:16000},async t=>{
    const {rpc,runtime}=harness(t,"catalog");
    await rpc("initialize",{clientInfo:{name:"history",version:"1"}});
    const starts=()=>fs.readFileSync(path.join(runtime,"starts"),"utf8").length;
    const params={threadId:"Рабочий"};
    const r=await rpc("thread/list");
    assert.ok(r.data.some(t=>t.id===params.threadId));
    assert.equal(starts(),1);
    await new Promise(resolve=>setTimeout(resolve,950));
    assert.equal((await rpc("thread/read",params)).thread.cwd,"Рабочий");
    assert.equal(starts(),2);
    await rpc("thread/resume",{...params,initialTurnsPage:{limit:1}});
    await new Promise(resolve=>setTimeout(resolve,950));
    assert.equal((await rpc("thread/read",params)).thread.cwd,"Рабочий");
    assert.equal(starts(),2);
    await rpc("thread/unsubscribe",params);
    await new Promise(resolve=>setTimeout(resolve,950));
    assert.equal((await rpc("thread/read",params)).thread.cwd,"Рабочий");
    assert.equal(starts(),3);
});
