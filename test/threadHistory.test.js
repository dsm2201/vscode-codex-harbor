"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {randomUUID:id}=require("node:crypto");
const {journalDir,families,organize}=require("../lib/threadHistory");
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
