"use strict";
// Isolated app-server and local Responses fixture. No user login, profile or chat.
const fs=require("node:fs"),path=require("node:path"),http=require("node:http"),os=require("node:os");
const assert=require("node:assert/strict");
const {Engine}=require("../lib/deskRuntime");
const {Owner}=require("../lib/deskHost");
const {once}=require("node:events");
const exe=process.argv[2];
assert.ok(exe&&fs.existsSync(exe),"Pass the installed codex.exe path");
let requests=0;
const server=http.createServer((req,res)=>{
    req.resume();
    if(!req.url.endsWith("/v1/responses")){res.writeHead(404);res.end();return;}
    requests++;
    res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
    const item={id:"msg_"+requests,type:"message",role:"assistant",content:[{type:"output_text",text:"QA answer",annotations:[]}],status:"completed"};
    const response={id:"r_"+requests,object:"response",model:"gpt-5.4",created_at:Math.floor(Date.now()/1000),status:"completed",
        output:[item],usage:{input_tokens:300,output_tokens:2,total_tokens:302}};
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
    const base="http://127.0.0.1:"+server.address().port;
    const env={SystemRoot:process.env.SystemRoot,Path:process.env.Path,TEMP:cwd,TMP:cwd,APPDATA:cwd,LOCALAPPDATA:cwd,
        USERPROFILE:cwd,HOME:cwd,CODEX_HOME:cwd,CODEX_SQLITE_HOME:cwd,HTTP_PROXY:base,HTTPS_PROXY:base};
    const args=["-c","sqlite_home="+JSON.stringify(cwd.replaceAll("\\","/")),"-c","analytics.enabled=false",
        "-c",'model_provider="fixture"',"-c",'model_providers.fixture={ name="fixture", base_url="'+base+'/v1", wire_api="responses", stream_max_retries=0, request_max_retries=0 }',
        "app-server"];
    const messages=[];
    const owner=new Owner(m=>engine.send(m),path.join(cwd,"notes"));
    const engine=new Engine({exe},args,env,(_,m)=>owner.fromCodex(m),()=>{});
    const call=(m,p)=>engine.call(m,p,Date.now()+5000);
    const viewer={ready:true,chats:new Set(),writable:true,write(line){messages.push(JSON.parse(line));}};
    const bridge={ready:true,mobile:true,chats:new Set(),writable:true,write(){}};
    owner.clients.add(viewer);owner.clients.add(bridge);
    const watch=t=>{
        viewer.chats.add(t.id);owner.metadata.set(t.id,{cwd:t.cwd});
        owner.fromClient(viewer,{id:"watch",method:"handoff/watch",params:{threadId:t.id,threshold:0,compactAt:80}});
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
        const prompt=async()=>{
            const {turn}=await call("turn/start",{threadId,cwd,input:[{type:"text",text:"QA",text_elements:[]}],sandboxPolicy:{type:"readOnly",networkAccess:false}});
            await waitFor(()=>row.turn===turn.id&&row.status==="готово");
        };
        async function waitFor(test){
            for(let n=0;n<150&&!test();n++)await new Promise(r=>setTimeout(r,100));
            assert.ok(test(),messages.map(m=>m.method+" "+(m.params?.state||m.params?.item?.type||"")).join(", "));
        }
        await prompt();
        const usage=n=>{
            const modelContextWindow=row.compaction.last?.window||100;
            owner.memory.event({method:"thread/tokenUsage/updated",params:{threadId,turnId:row.turn,
                tokenUsage:{last:{totalTokens:Math.ceil(n*modelContextWindow/100)},modelContextWindow}}});
        };
        usage(96);
        assert.equal(row.high,false);
        await call("thread/compact/start",{threadId});
        await waitFor(()=>row.compaction.count===1&&row.status==="готово");
        assert.equal(row.next,undefined);assert.equal(row.high,false);
        assert.ok(Number.isInteger(row.compaction.history[0].after)&&row.compaction.history[0].after<80);
        console.log("CLI compact",row.compaction.count,"post",row.compaction.history[0].after,
            messages.filter(m=>m.params?.item?.type==="contextCompaction"||m.method==="thread/compacted").map(m=>m.method));
        await prompt();
        await call("thread/compact/start",{threadId});
        await waitFor(()=>row.compaction.count===2&&row.status==="готово");
        assert.equal(row.next,undefined);assert.equal(row.high,false);
        assert.ok(Number.isInteger(row.compaction.history[0].after)&&row.compaction.history[0].after<80);
        console.log("CLI compact",row.compaction.count,"post",row.compaction.history[0].after);
        await prompt();
        const originalRequests=requests;
        // Inject two residuals after the real CLI turn. The DB, queue, transfer and archive are real.
        for(const [id,n] of [["first",82],["second",81]]){
            const item={type:"contextCompaction",id};
            const emit=method=>owner.memory.event({method,params:{threadId,turnId:row.turn,item}});
            usage(95);emit("item/started");usage(n);emit("item/completed");
        }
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
    }finally{
        const closed=once(engine.child,"close");
        engine.stop();
        await closed;
        fs.rmSync(cwd,{recursive:true,force:true,maxRetries:5});
    }
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{server.close();server.closeAllConnections();});
