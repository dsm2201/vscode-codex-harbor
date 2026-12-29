"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {EventEmitter}=require("node:events");
const {PassThrough}=require("node:stream");
const {randomUUID}=require("node:crypto");
const os=require("node:os"),path=require("node:path"),fs=require("node:fs");
const {requireDesktop,desktopError,serverCommand}=require("../lib/transport");
const {reason}=require("../lib/diagnose");
const {status,describe,setChoice,getChoice,prepareTurn}=require("../lib/deskStatus");
test("context meter shows measured usage, completed compactions and a warning only when transfer is due",()=>{
    const {contextMeter}=require("../lib/deskPlus");
    const meter=(contextPercent,threshold=80)=>contextMeter({contextPercent},threshold);
    assert.equal(meter(undefined).text,"▱▱▱▱▱ —");
    assert.equal(meter(0).text,"▱▱▱▱▱ 0%");
    assert.equal(meter(42).text,"▰▰▱▱▱ 42%");
    assert.equal(meter(79).warning,false);
    assert.equal(meter(80).warning,false);
    assert.equal(meter(80,90).warning,false);
    assert.equal(meter(105).text,"▰▰▰▰▰ 105%");
    assert.match(meter(10,0).tooltip,/отключён/);
    const stats={count:14,history:[{before:96,after:81},{before:95,after:83}],streak:2};
    const high=contextMeter({contextPercent:86,compaction:stats},80);
    assert.match(high.text,/86%.*14/);assert.match(high.tooltip,/96% → 81%/);assert.equal(high.warning,true);
    assert.equal(contextMeter({contextPercent:95,compaction:{...stats,streak:1}},80).warning,false);
    assert.match(meter(96,100).tooltip,/только при исчерпании/);
    assert.match(contextMeter({legacy:true},80).tooltip,/прежняя служба/);
});
test("initial usage stays with its chat and cannot overwrite a newer sample",()=>{
    const live=require("../lib/deskActivity").activity(os.tmpdir(),()=>{},{});
    const key=randomUUID(),other=randomUUID();
    for(const id of [key,other])live.note("local",id,"ready");
    const last=(host,n)=>live.event(host,key,{method:"handoff/lastUsage",params:{contextPercent:n}});
    last("remote",93);last("local",-1);
    assert.equal(live.rows.get(key).contextPercent,undefined);
    last("local",30);
    assert.equal(live.rows.get(key).contextPercent,30);
    live.event("local",key,{method:"thread/tokenUsage/updated",params:{tokenUsage:{last:{totalTokens:111},modelContextWindow:200}}});
    last("local",30);
    assert.equal(live.rows.get(key).contextPercent,55);
    assert.equal(live.rows.get(other).contextPercent,undefined);
});
test("provider retries and compaction are separate from transport loss and exclude message content",()=>{
    const {activity,describe}=require("../lib/deskActivity");
    const a=activity(os.tmpdir(),()=>{},{});
    const key=randomUUID(),turnId=randomUUID();
    const event=(method,params)=>a.event("local",key,{method,params:{turnId,...params}});
    event("turn/started",{turn:{id:turnId}});
    event("error",{willRetry:true,error:{message:"secret"}});
    const row=a.rows.get(key);
    assert.equal(row.state,"provider");
    assert.match(describe(row),/повторяет запрос/);
    event("item/agentMessage/delta",{delta:"secret"});
    assert.equal(row.state,"working");
    event("item/started",{item:{type:"contextCompaction"}});
    assert.equal(row.state,"compacting");
    event("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:105},modelContextWindow:100}});
    event("thread/tokenUsage/updated",{turnId:randomUUID(),tokenUsage:{last:{totalTokens:1},modelContextWindow:100}});
    assert.match(describe(row),/Контекст 105%/);
    assert.doesNotMatch(JSON.stringify(row),/secret/);
    event("turn/completed",{turn:{id:turnId,status:"completed"}});
    assert.equal(row.state,"done");
});
const {hostKey}=require("../lib/panelRoutes");
test("desktop requirement is scoped to the opted-in live Desk window and preserves explicit restrictions",t=>{
    const {markDesk,isDeskHost,desktopTurn}=require("../lib/deskStatus");
    const root=temp(t),dir=path.join(root,"versions","one");
    assert.equal(markDesk(root),undefined);
    fs.writeFileSync(path.join(root,"desk-access.json"),JSON.stringify({requireDefaultDesktop:true}));
    const marker=markDesk(root);
    const env={CODEX_ACCOUNT_PROFILES_HOST_PID:String(process.pid),CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:String(Date.now()-process.uptime()*1000)};
    assert.equal(isDeskHost(dir,env),true);
    assert.equal(isDeskHost(dir,{...env,CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:"1"}),false);
    assert.equal(isDeskHost(dir,{}),false);
    const input={approvalPolicy:"on-request"};
    assert.deepEqual(desktopTurn(input),{...input,sandboxPolicy:{type:"dangerFullAccess"}});
    assert.equal(desktopTurn({permissions:":danger-full-access"}).sandboxPolicy,undefined);
    assert.throws(()=>desktopTurn({sandboxPolicy:{type:"readOnly"}}),/не отправлено/);
    assert.throws(()=>desktopTurn({permissions:":workspace"}),/не отправлено/);
    marker.dispose();
    assert.equal(isDeskHost(dir,env),false);
});
function fake(){
    const child=new EventEmitter(),sent=[];
    child.stdin=new PassThrough();
    child.stdin.on("data",b=>sent.push(b.toString()));
    child.stderr=new PassThrough();
    child.kill=()=>{child.killed=true;child.emit("close")};
    return {child,sent};
}
test("gate requires a nonzero Windows session even when SSH accepts the key",async()=>{
    const {child,sent}=fake();
    requireDesktop(child,300);
    child.stdin.write("initialize\n");
    child.stderr.write("HANDOFF_DESKTOP_READY=0\r\n");
    assert.deepEqual(sent,[]);
    child.stderr.write("HANDOFF_DESK");
    child.stderr.write("TOP_READY=12\r\n");
    child.stdin.write("more\n");
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(sent,["initialize\n","more\n"]);
    assert.equal(child.desktopSession,12);
    child.kill();
});
test("no login, conflicting sessions, old forced command and startup failures block all traffic",async()=>{
    for(const key of ["LOGIN","MULTIPLE","UPDATE","FAILED","PROFILE"]){
        const {child,sent}=fake();
        requireDesktop(child,50);
        child.stdin.write("never send");
        child.stderr.write("HANDOFF_DESKTOP_"+key);
        child.kill();
        assert.equal(reason(child.desktopIssue),key==="UPDATE"?"desktopUpdate":"desktopSession");
        assert.ok(desktopError(child.desktopIssue));
        assert.deepEqual(sent,[]);
    }
    const {child,sent}=fake();
    requireDesktop(child,12);
    child.stdin.write("do not replay");
    await new Promise(resolve=>setTimeout(resolve,30));
    assert.ok(child.killed);assert.equal(reason(child.desktopIssue),"timeout");assert.deepEqual(sent,[]);
    assert.match(desktopError(child.desktopIssue),/вовремя/);
});
test("incoming SSH can only start the installed relay",()=>{
    for(const mode of ["direct","switcher","auto"]){
        const cmd=serverCommand({host:"lab",user:"test",machine:"LAB",mode});
        const ps=Buffer.from(cmd.split(" ").at(-1),"base64").toString("utf16le");
        assert.ok(cmd.length<7600);
        assert.match(ps,/HANDOFF_DESKTOP_UPDATE/);
        assert.match(ps,/HandoffRelay\.exe/);
        assert.match(ps,/& \$bridge$/);
        assert.doesNotMatch(ps,/SSH_ORIGINAL_COMMAND|@opts app-server|Invoke-Expression/);
    }
});
function temp(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"HandoffIdentity-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
    return dir;
}
const fixture={model:"demo",displayName:"Demo",supportedReasoningEfforts:[{reasoningEffort:"high"}]};
test("per-PC identity shows verified name, limits and models without private RPC data",async t=>{
    const dir=temp(t);
    const email="person@example.invalid";
    fs.writeFileSync(path.join(dir,"accounts.json"),JSON.stringify({accounts:[{email,name:"TestPro",enabled:true}]}));
    const data={"account/read":{account:{email,planType:"prolite",secret:"private"}},
        "model/list":{data:[fixture,{...fixture,model:"hidden",hidden:true}]},
        "account/rateLimits/read":{rateLimits:{primary:{usedPercent:22,windowDurationMins:300}}}};
    const r=await status(async m=>data[m],6,dir);
    assert.equal(r.session,6);assert.equal(r.label,"TestPro");
    assert.equal(describe(r),"TestPro · Pro Lite · 5 ч 78%");
    assert.equal(r.models.length,1);assert.doesNotMatch(JSON.stringify(r),/example|private|hidden/);
    const partial=await status(async m=>{if(m!=="model/list")throw Error("x");return data[m]},1,dir);
    assert.deepEqual(partial.windows,[]);assert.equal(partial.models.length,1);
});
test("model choices stay inside one host and thread and never alter access or override an unsupported model",t=>{
    const dir=temp(t),host=hostKey({host:"test"}),id=randomUUID(),choice={model:"demo",effort:"high"};
    setChoice(dir,host,id,choice);
    assert.equal(getChoice(dir,host,randomUUID()),null);
    assert.equal(getChoice(dir,"local",id),null);
    assert.deepEqual(getChoice(dir,host,id),choice);
    const params={model:"native",effort:"low",sandboxPolicy:{type:"readOnly"},collaborationMode:{mode:"default",settings:{model:"native",developer_instructions:"text"}}};
    const info={models:[{model:"demo",efforts:["high"]}]};
    assert.throws(()=>prepareTurn(params,null,info,"host"),/недоступна/);
    assert.throws(()=>prepareTurn(params,choice,{models:[]},"host"),/недоступна/);
    assert.throws(()=>prepareTurn(params,{...choice,effort:"low"},info,"host"),/уровень/);
    const next=prepareTurn(params,choice,info,"host");
    assert.equal(next.model,"demo");assert.equal(next.effort,"high");
    assert.equal(next.collaborationMode.settings.model,"demo");
    assert.equal(next.collaborationMode.settings.reasoning_effort,"high");
    assert.equal(next.collaborationMode.settings.developer_instructions,"text");
    assert.equal(next.sandboxPolicy,params.sandboxPolicy);
    assert.equal(params.model,"native");assert.equal(params.collaborationMode.settings.model,"native");
    assert.throws(()=>setChoice(dir,host,"../test",choice));
    setChoice(dir,host,id,null);assert.equal(getChoice(dir,host,id),null);
});
