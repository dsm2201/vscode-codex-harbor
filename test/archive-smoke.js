"use strict";
// Isolated app-server and local Responses fixture. No user login, profile or chat.
const fs=require("node:fs"),path=require("node:path"),http=require("node:http"),os=require("node:os");
const assert=require("node:assert/strict");
const {Engine}=require("../lib/deskRuntime");
const {Owner}=require("../lib/deskHost");
const {versionPage,conversation}=require("../lib/versionReader");
const {families,organize}=require("../lib/threadHistory");
const {row:toRow}=require("../lib/deskCatalog");
const {once}=require("node:events");
const exe=process.argv[2];
const limit=process.argv.includes("--limit"),manual=process.argv.includes("--manual");
const automatic=!manual&&!limit;
assert.ok(exe&&fs.existsSync(exe),"Pass the installed codex.exe path");
let requests=0;
const server=http.createServer((req,res)=>{
    req.resume();
    if(!req.url.endsWith("/v1/responses")){res.writeHead(404);res.end();return;}
    requests++;
    if(limit&&requests===2){
        res.writeHead(400,{"Content-Type":"application/json"});
        res.end(JSON.stringify({error:{code:"context_length_exceeded",type:"invalid_request_error",param:"input",
            message:"This model has exceeded its maximum context length."}}));
        return;
    }
    const used=automatic&&[1,3].includes(requests)?245000:300;
    res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
    const item={id:"msg_"+requests,type:"message",role:"assistant",content:[{type:"output_text",text:"QA answer",annotations:[]}],status:"completed"};
    const response={id:"r_"+requests,object:"response",model:"gpt-5.4",created_at:Math.floor(Date.now()/1000),status:"completed",
        output:[item],usage:{input_tokens:used,output_tokens:2,total_tokens:used+2}};
    for(const x of [
        {type:"response.created",response:{...response,status:"in_progress",output:[]}},
        {type:"response.output_item.added",output_index:0,item:{...item,content:[],status:"in_progress"}},
        {type:"response.output_text.delta",item_id:item.id,output_index:0,content_index:0,delta:"QA answer"},
        {type:"response.output_item.done",output_index:0,item},{type:"response.completed",response}
    ])res.write("event: "+x.type+"\ndata: "+JSON.stringify(x)+"\n\n");
    res.end();
});
async function run(){
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-archive-"));
    process.env.HANDOFF_PROFILE_HOME=cwd;
    const base="http://127.0.0.1:"+server.address().port;
    const env={SystemRoot:process.env.SystemRoot,Path:process.env.Path,TEMP:cwd,TMP:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,
        USERPROFILE:cwd,HOME:cwd,CODEX_HOME:cwd,CODEX_SQLITE_HOME:cwd,HTTP_PROXY:base,HTTPS_PROXY:base};
    const args=["-c","sqlite_home="+JSON.stringify(cwd.replaceAll("\\","/")),"-c","analytics.enabled=false",
        "-c",'model_provider="fixture"',"-c",'model_providers.fixture={ name="fixture", base_url="'+base+'/v1", wire_api="responses", stream_max_retries=0, request_max_retries=0 }',
        "-c","model_auto_compact_token_limit=200000","app-server"];
    const messages=[];
    const owner=new Owner(m=>engine.send(m),path.join(cwd,"notes"));
    const engine=new Engine({exe},args,env,(_,m)=>owner.fromCodex(m),()=>{});
    const call=(m,p)=>engine.call(m,p,Date.now()+5000);
    const viewer={ready:true,chats:new Set(),writable:true,write(line){messages.push(JSON.parse(line));}};
    const bridge={ready:true,mobile:true,chats:new Set(),writable:true,write(){}};
    owner.clients.add(viewer);owner.clients.add(bridge);
    const watch=t=>{
        viewer.chats.add(t.id);owner.metadata.set(t.id,{cwd:t.cwd});
        owner.fromClient(viewer,{id:"watch",method:"handoff/watch",params:{threadId:t.id,threshold:0,compactAt:limit?100:80}});
        const reply=messages.at(-1);
        assert.ok(reply.id==="watch"&&reply.result?.ok);
        return reply.result;
    };
    try{
        await call("initialize",{clientInfo:{name:"handoff_qa",version:"0.1"},capabilities:{experimentalApi:true}});
        engine.send({method:"initialized"});
        const {thread:t}=await call("thread/start",{cwd,ephemeral:false});
        assert.ok(t.path?.startsWith(cwd));
        const threadId=t.id;
        watch(t);
        const row=owner.memory.rows.get(threadId);
        const prompt=async(status="готово")=>{
            const {turn}=await call("turn/start",{threadId,cwd,input:[{type:"text",text:"QA",text_elements:[]}],sandboxPolicy:{type:"readOnly",networkAccess:false}});
            await waitFor(()=>row.turn===turn.id&&row.status===status);
        };
        async function waitFor(test){
            for(let n=0;n<150&&!test();n++)await new Promise(r=>setTimeout(r,100));
            assert.ok(test(),messages.map(m=>m.method+" "+(m.params?.state||m.params?.item?.type||"")).join(", "));
        }
        const usage=n=>{
            const modelContextWindow=row.compaction.last?.window||100;
            owner.memory.event({method:"thread/tokenUsage/updated",params:{threadId,turnId:row.turn,
                tokenUsage:{last:{totalTokens:Math.ceil(n*modelContextWindow/100)},modelContextWindow}}});
        };
        await prompt();
        assert.equal(row.high,false);
        if(limit){
            await prompt("лимит контекста");
            assert.equal(row.compaction.exhausted,true);
            assert.equal(row.compaction.count,0);
            console.log("CLI contextWindowExceeded",(await owner.memory.read(threadId)).status.type);
        }else{
            for(let i=1;i<=2;i++){
                if(manual){
                    usage(96);
                    assert.equal(row.high,false);
                    await call("thread/compact/start",{threadId});
                    await waitFor(()=>row.compaction.count===i&&row.status==="готово");
                }else await prompt();
                assert.equal(row.compaction.count,i);
                assert.equal(row.next,undefined);assert.equal(row.high,false);
                const {before,after}=row.compaction.history[0];
                assert.ok(before>=80&&Number.isInteger(after)&&after<80);
                console.log("CLI",manual?"manual":"automatic",i,{before,after});
                if(manual)await prompt();
            }
            // Reopen through the actual owner without sending any new input.
            const beforeReopen=requests;
            // System instructions and CLI accounting affect the post-compaction
            // percentage. The reopened history must retain both actual readings.
            const observed=row.compaction.history.map(({before,after})=>({before,after}));
            owner.fromClient(viewer,{id:"reopen",method:"thread/resume",params:{threadId,excludeTurns:true}});
            await waitFor(()=>messages.some(m=>m.id==="reopen"));
            const reopened=messages.find(m=>m.id==="reopen").result.thread;
            assert.equal(reopened.id,threadId);
            owner.fromClient(viewer,{id:"readStats",method:"handoff/watch",params:{threadId,threshold:0,compactAt:80,history:true}});
            assert.equal(messages.find(m=>m.id==="readStats").result.history,true);
            await waitFor(()=>messages.some(m=>m.params?.state==="history"));
            const saved=messages.find(m=>m.params?.state==="history").params;
            assert.equal(saved.compaction.count,2);assert.ok(Number.isInteger(saved.contextPercent));
            if(automatic)assert.ok(observed.every(r=>Math.floor(r.before)===94&&r.after>0&&r.after<10));
            // The live meter uses whole percentages. The rollout may provide decimals.
            const whole=({before,after})=>[Math.floor(before),Math.floor(after)];
            // The manual fixture injects the 96% signal directly into memory.
            // That synthetic 'before' reading is absent from the CLI rollout.
            if(automatic)assert.deepEqual(saved.compaction.history.map(whole),observed.map(whole));
            else assert.deepEqual(saved.compaction.history.map(r=>Math.floor(r.after)),observed.map(r=>r.after));
            assert.equal(requests,beforeReopen);
            console.log("CLI resume without model request",saved.contextPercent,saved.compaction.history);
            // Inject two weak results after the real CLI turn. The DB, queue, transfer and archive are real.
            for(const [id,n] of [["first",82],["second",81]]){
                const item={type:"contextCompaction",id};
                const emit=method=>owner.memory.event({method,params:{threadId,turnId:row.turn,item}});
                usage(95);emit("item/started");usage(n);emit("item/completed");
            }
        }
        const originalRequests=requests;
        for(let n=0;n<150&&!row.next;n++)await new Promise(r=>setTimeout(r,100));
        const next=row.next;
        assert.ok(next,messages.map(m=>m.method+" "+(m.params?.state||"")).join(", "));
        const result=await call("thread/resume",{threadId:next,excludeTurns:true});
        assert.equal(result.thread.id,next);
        const resumed=watch(result.thread);
        assert.ok(Number.isInteger(resumed.contextPercent)&&resumed.contextPercent<80);
        const list=async archived=>(await call("thread/list",{limit:5,archived,modelProviders:[],useStateDbOnly:true})).data.map(r=>r.id);
        assert.ok((await list(false)).includes(threadId));
        const reply=await new Promise(resolve=>{
            bridge.write=line=>{const m=JSON.parse(line);if(m.id==="archive")resolve(m.result);};
            owner.fromClient(bridge,{id:"archive",method:"handoff/archivePrevious",params:{threadId,next,cwd}});
        });
        assert.deepEqual(reply,{archived:true,threadId,next});
        assert.deepEqual(await list(false),[next]);
        assert.deepEqual(await list(true),[threadId]);
        assert.ok(messages.some(m=>m.method==="thread/archived"&&m.params.threadId===threadId));
        assert.equal(requests,originalRequests+1);
        console.log({localResponses:requests,active:1,archived:1});
        const dir=owner.memory.dir,active=toRow(result.thread,"local");
        active.family=families(dir,[active])[next];
        assert.ok(active.family.current);
        const older=await versionPage(call,[active],dir,t=>toRow(t,"local"),()=>{});
        const previous=organize([active,...older]).find(t=>t.prior);
        assert.equal(previous?.id,threadId);
        assert.ok(previous.leftAt&&previous.archived);
        const found=[];
        const local={id:"local",name:"QA",local:true};
        const search=require("../lib/archiveMemory").createArchive({
            devices:[local],assertCurrent(){},async read(spec,fn){
                assert.equal(spec,local);
                return fn(async(m,p)=>{
                    assert.ok(["thread/list","thread/read","thread/turns/list"].includes(m));
                    const result=await call(m,p);
                    if(m==="thread/list"){
                        result.harborFamilies=families(dir,result.data);
                        result.harborTimeline=require("../lib/threadHistory").timeline(dir,result.data);
                    }
                    return result;
                });
            }
        },()=>true,m=>found.push(m));
        await search.handle({type:"archiveFind",text:"QA answer",onlyOld:true});
        assert.equal(found.at(-1).count,1);
        assert.equal(found[0].item.archived,true);
        assert.ok(found[0].item.events.some(e=>e.kind==="prior"));
        assert.ok(found[0].item.events.some(e=>e.kind==="archive"));
        await search.handle({type:"archiveRead",token:found[0].item.token});
        assert.ok(found.at(-1).messages.some(m=>m.text==="QA answer"));
        assert.equal(requests,originalRequests+1);
        const browse=restore=>conversation(call,previous,null,restore,dir,()=>{},(a,b)=>a===b);
        const page=await browse(false);
        assert.ok(page.messages.some(m=>m.text==="QA answer"));
        assert.deepEqual(await list(true),[threadId]);
        await browse(true);
        assert.deepEqual(await list(true),[]);
        assert.equal(requests,originalRequests+1);
        assert.ok(families(dir,[active])[next].current);
        await call("thread/resume",{threadId,excludeTurns:true});
        watch(t);
        assert.ok(families(dir,[active])[next].current);
        await call("turn/start",{threadId,cwd,input:[{type:"text",text:"QA again",text_elements:[]}],sandboxPolicy:{type:"readOnly",networkAccess:false}});
        await waitFor(()=>families(dir,[active])[next].leftAt&&owner.memory.rows.get(threadId).status==="готово");
        assert.ok(families(dir,[t])[threadId].current);
        console.log("CLI preview, restore, resume, switch on new user message OK");
    }finally{
        const closed=once(engine.child,"close");
        engine.stop();
        await closed;
        fs.rmSync(cwd,{recursive:true,force:true,maxRetries:5});
    }
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{server.close();server.closeAllConnections();});
