"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {randomUUID:id}=require("node:crypto");
const {journalDir,families,organize,activateVersion,rememberActive}=require("../lib/threadHistory");
const {versionPage,conversation}=require("../lib/versionReader");
const {readUsage}=require("../lib/sessionUsage");
const {activity}=require("../lib/deskActivity");
const {contextMeter}=require("../lib/deskPlus");
function temp(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-history-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
    return root;
}
function state(dir,key,data){
    fs.mkdirSync(path.join(dir,key),{recursive:true});
    fs.writeFileSync(path.join(dir,key,"state.json"),JSON.stringify({key,...data}));
}
test("a resumed source wins over its unused continuation, including an older branch in another project",t=>{
    const root=temp(t),dir=journalDir(root,"profile1");
    const [a,b,c,d,other]=Array.from({length:5},()=>id());
    state(dir,a,{next:c,lastCompleted:b});state(dir,b,{previous:a});
    state(dir,c,{previous:a,next:d});state(dir,d,{previous:c});
    const rows=[a,b,c,d,other].map((key,i)=>({id:key,host:"local",title:"Project",project:i===1?"Old":"New",
        updatedAt:[21,31,50,37,43][i],recencyAt:[21,31,50,37,43][i]}));
    const links=families(dir,rows);
    assert.deepEqual(Object.keys(families(journalDir(root,"profile2"),rows)),[]);
    const mapped=rows.map(r=>({...r,family:links[r.id]}));
    const active=items=>organize(items).filter(t=>!t.prior).map(t=>t.id);
    assert.deepEqual(active(mapped),[c,other]);
    assert.deepEqual(active([...mapped.slice(3),...mapped.slice(0,3),mapped[2]]),[c,other]);
    assert.deepEqual(active(mapped.filter(t=>t.id!==a)),[c,other]);
    mapped[3].recencyAt=55;
    assert.deepEqual(active(mapped),[other,d]);
    mapped[2].running=true;
    assert.deepEqual(active(mapped),[c,other]);
    mapped[3].running=true;
    assert.deepEqual(active(mapped),[c,other,d]);
});
test("incomplete links, cycles and equal titles cannot hide independent chats",t=>{
    const dir=temp(t),a=id(),b=id(),c=id();
    const rows=[a,b,c].map(id=>({id,title:"Same",host:"local"}));
    function all(){
        const links=families(dir,rows);
        const shown=organize(rows.map(r=>({...r,family:links[r.id]})));
        assert.ok(shown.every(t=>!t.prior));
    }
    state(dir,a,{intent:{id:b}});state(dir,b,{previous:a});all();
    state(dir,a,{previous:b,next:b});state(dir,b,{previous:a,next:a});all();
    state(dir,b,{previous:"../private"});all();
    fs.writeFileSync(path.join(dir,a,"state.json"),"{");all();
});
test("the label freezes at transfer, survives a reopen and changes only after a genuine return",t=>{
    const dir=temp(t),a=id(),b=id(),at=1735123456000;
    state(dir,a,{next:b});state(dir,b,{previous:a});
    const list=()=>{
        const rows=[{id:a,updatedAt:at+10,title:"renamed"},{id:b,updatedAt:at,title:"second"}];
        const links=families(dir,rows);
        return organize(rows.map(r=>({...r,host:"local",family:links[r.id]})));
    };
    activateVersion(dir,b,{source:a,title:"First",at});
    activateVersion(dir,b,{at:at+1});
    assert.equal(list()[0].original,"First");assert.equal(list()[0].leftAt,at);
    assert.equal(list()[1].versions,1);
    const [old,active]=list();
    assert.equal(active.id,b);assert.equal(old.currentId,b);
    rememberActive(dir,old);
    assert.equal(list()[0].leftAt,at);
    activateVersion(dir,a,{at:at+3});
    activateVersion(dir,b,{at:at+2});
    const [first,second]=list();
    assert.ok(!first.prior&&second.prior);assert.equal(second.currentId,a);
    assert.equal(second.leftAt,at+3);assert.equal(second.original,"second");
    assert.equal(first.leftAt,undefined);
    const foreign={...second,host:"remote",archived:false};
    assert.ok(!organize([first,second,foreign]).find(i=>i.host==="remote").prior);
});
test("legacy history retains activity as a fallback and dates the next switch, without rewriting the chats",t=>{
    const dir=temp(t),a=id(),b=id(),at=1735123456000;
    state(dir,a,{next:b});state(dir,b,{previous:a});
    const rows=[{id:a,recencyAt:1,updatedAt:22},{id:b,recencyAt:11,updatedAt:11}];
    const list=()=>{
        const links=families(dir,rows);
        return organize(rows.map(r=>({...r,host:"local",family:links[r.id]})));
    };
    const older=list()[0];
    assert.equal(older.leftAt,undefined);assert.equal(older.lastActive,1000);
    assert.equal(fs.existsSync(path.join(dir,"versions")),false);
    rememberActive(dir,older);
    rows[0].recencyAt=30;
    assert.equal(list()[0].prior,true);
    activateVersion(dir,a,{at});
    assert.equal(list()[1].leftAt,at);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,a,"state.json"))),{key:a,next:b});
});
test("archived versions are paged by confirmed family, independent titles and profiles stay out",async t=>{
    const dir=temp(t),a=id(),b=id(),c=id(),d=id(),extra=id();
    state(dir,a,{next:b});state(dir,b,{previous:a});
    state(dir,c,{next:d});state(dir,d,{previous:c});
    state(dir,extra,{previous:a});
    const rows=[{id:b,family:families(dir,[{id:b}])[b]}];
    let pages=0;
    const call=async(method,p)=>{
        assert.equal(method,"thread/list");assert.ok(p.archived);pages++;
        if(!p.cursor)return {data:[{id:c},{id:extra}],nextCursor:"next"};
        assert.equal(p.cursor,"next");
        return {data:[{id:a},{id:b}],nextCursor:"next"};
    };
    const found=await versionPage(call,rows,dir,x=>x,()=>{});
    assert.equal(pages,2);assert.deepEqual(found.map(r=>r.id),[a]);
    assert.ok(found[0].archived);
    assert.deepEqual(await versionPage(call,rows,temp(t),x=>x,()=>{}),[]);
    assert.deepEqual(await versionPage(assert.fail,[{id:id()}],dir,x=>x,()=>{}),[]);
    const [previous]=organize([...found,...rows]);
    assert.equal(previous.currentId,b);assert.equal(previous.prior,true);
});
test("reader exposes text in order and never retries a write or restores stale identifiers",async t=>{
    const dir=temp(t),a=id(),b=id();
    state(dir,a,{next:b});state(dir,b,{previous:a});
    const old={id:a,cwd:"C:/Project",archived:true,family:families(dir,[{id:a}])[a]};
    const thread={id:a,cwd:old.cwd,path:"C:/Profile/archived_sessions/file.jsonl"};
    let writes=0,stale=false;
    const call=async(method,p)=>{
        assert.equal(p.threadId,a);
        if(method==="thread/read")return {thread};
        if(method==="thread/unarchive"){writes++;throw Error("timeout");}
        assert.equal(method,"thread/turns/list");assert.equal(p.cursor,"more");
        return {nextCursor:"next",data:[{items:[{type:"agentMessage",text:"answer"}]},{items:[
            {type:"userMessage",content:[{type:"text",text:"question"},{type:"image",text:"other"}]},
            {type:"commandExecution",text:"not a message"}]}]};
    };
    const read=(restore,check=()=>{})=>conversation(call,old,"more",restore,dir,check,(a,b)=>a===b);
    assert.deepEqual(await read(false),{messages:[{user:true,text:"question"},{user:false,text:"answer"}],next:"next"});
    await assert.rejects(read(true,()=>{if(stale)throw Error("profile");stale=true;}),/profile/);
    thread.archived=false;await assert.rejects(read(true));delete thread.archived;
    thread.cwd="other";await assert.rejects(read(true));thread.cwd=old.cwd;
    assert.equal(writes,0);await assert.rejects(read(true),/timeout/);assert.equal(writes,1);
    state(dir,a,{});await assert.rejects(read(true));assert.equal(writes,1);
});
function log(home,key){
    const folder=path.join(home,"sessions","2026","12","01");
    fs.mkdirSync(folder,{recursive:true});
    return path.join(folder,"rollout-2026-12-01T10-20-10-"+key+".jsonl");
}
const event=(type,payload)=>JSON.stringify({timestamp:"2026-12-01T00:00:00Z",ordinal:40,type,payload})+"\n";
const tokens=n=>event("event_msg",{type:"token_count",info:{model_context_window:1000,last_token_usage:{total_tokens:n}}});
test("rollout metering skips huge payloads, ignores injected text and reads only complete events",async t=>{
    const home=temp(t),key=id(),file=log(home,key);
    const marked=event("compacted",{message:"private",replacement_history:"x".repeat(900000)});
    fs.writeFileSync(file,event("session_meta",{id:key})+event("response_item",{text:tokens(999)+marked})+
        tokens(940)+tokens(5)+marked+tokens(110)+tokens(923)+marked+tokens(121)+tokens(935)+marked+
        tokens(140)+tokens(951)+marked+event("event_msg",{type:"context_compacted"})+tokens(153)+tokens(261)+tokens(999).slice(0,-5));
    const view=await readUsage(file,key,home);
    assert.equal(view.contextPercent,26);assert.equal(view.compaction.count,4);
    assert.deepEqual(view.compaction.history,[{before:95.1,after:15.3},{before:93.5,after:14},{before:92.3,after:12.1}]);
    assert.doesNotMatch(JSON.stringify(view),/private|replacement_history|token_count/);
    const other=id(),wrong=log(home,other);
    fs.copyFileSync(file,wrong);
    assert.equal(await readUsage(file,other,home),undefined);
    assert.equal(await readUsage(wrong,other,home),undefined);
    assert.equal(await readUsage(file,key,path.join(home,"other")),undefined);
    fs.writeFileSync(file,event("session_meta",{id:key})+tokens(951)+marked);
    assert.equal((await readUsage(file,key,home)).contextPercent,undefined);
});
test("stored readings fill the idle meter, zero is explicit, new usage always wins",()=>{
    const live=activity(os.tmpdir(),()=>{},{}),key=id();
    const emit=(method,params,host="local")=>live.event(host,key,{method,params});
    live.note("local",key,"ready");
    const row=live.rows.get(key);
    const empty={count:0,history:[],streak:0};
    emit("handoff/lastUsage",{legacy:true});
    emit("handoff/history",{contextPercent:45,baseline:0,compaction:empty},"ab".repeat(10));
    assert.equal(row.contextPercent,undefined);
    emit("handoff/history",{contextPercent:45,baseline:0,compaction:empty});
    const view=contextMeter(row,80);
    assert.match(view.text,/45%.*fold\)0/);assert.match(view.tooltip,/прежняя служба/);
    assert.equal(row.historical,true);
    emit("thread/tokenUsage/updated",{tokenUsage:{last:{totalTokens:78},modelContextWindow:100}});
    emit("handoff/history",{contextPercent:21,baseline:0,compaction:{count:3,streak:2,exhausted:true,history:[{before:95.1,after:21}]}});
    assert.equal(row.contextPercent,78);assert.ok(!row.historical);
    assert.equal(contextMeter(row,80).warning,false);
    assert.match(contextMeter(row,80).tooltip,/95,1% → 21%/);
});
test("live counts overlap an imported history without double counting or inheriting a transfer",()=>{
    const live=activity(os.tmpdir(),()=>{},{}),key=id();
    live.note("local",key,"ready");
    const row=live.rows.get(key);
    const update=(count,after)=>live.event("local",key,{method:"handoff/context",params:{
        compaction:{count,history:[{before:94,after}],streak:0}}});
    update(2,12);
    update(3,14);
    live.event("local",key,{method:"handoff/history",params:{contextPercent:30,baseline:2,
        compaction:{count:6,history:[{before:96,after:12},{before:92,after:10}],streak:0}}});
    assert.equal(row.compaction.count,7);
    assert.deepEqual(row.compaction.history.map(x=>x.after),[14,12,10]);
    update(3,13);assert.equal(row.compaction.count,7);assert.equal(row.compaction.history[0].after,13);
    assert.equal(row.transfer,undefined);
});

test("restoring a chat preserves transition dates, deduplicates archive events and follows only proven continuations",t=>{
    const dir=temp(t),a=id(),b=id();
    const {timeline,note,successor}=require("../lib/threadHistory");
    state(dir,a,{next:b});state(dir,b,{previous:a});
    activateVersion(dir,b,{source:a,at:400});
    assert.equal(successor(dir,a),b);
    note(dir,a,"archive",500);note(dir,a,"archive",510);
    note(dir,a,"restore",600);activateVersion(dir,a,{at:700});
    assert.equal(successor(dir,a),undefined);
    assert.equal(successor(dir,b),a);
    assert.deepEqual(timeline(dir,[{id:a}])[a].map(x=>x.at),[400,500,600,700]);
    assert.deepEqual(Object.keys(timeline(dir,[{id:"../"}])),[]);
});
