"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
const {createArchive}=require("../lib/archiveMemory");
function fixture(){
    const id=randomUUID(),row={id,name:"Example",cwd:"C:\\Demo",updatedAt:10};
    let current=true;
    const posts=[],calls=[],profile={id:"p",home:"x",email:""};
    const devices=[{id:"a",name:"One",profile:()=>profile},{id:"b",name:"Two"},{id:"c",name:"Offline"}];
    const catalog={devices,assertCurrent(){},async read(spec,fn){
        if(spec.id==="c")throw Error("offline");
        return fn(async(method,q)=>{
            calls.push([method,q]);
            if(method==="thread/list"){
                return {data:q.archived?[{...row,archived:true,archivedAt:20}]:[]};
            }
            if(method==="thread/read")return {thread:row};
            if(method==="thread/turns/list")return {nextCursor:q.cursor?null:"old",data:[{items:[
                {type:"reasoning",text:"private"},{type:"commandExecution",command:"private"},
                {type:"userMessage",content:[{type:"image",url:"private"},{type:"text",text:q.cursor?"Ключевое слово":"новое"}]},
                {type:"agentMessage",text:spec.name}]}]};
            throw Error("unsafe");
        });
    }};
    const handle=createArchive(catalog,()=>current,m=>posts.push(m)).handle;
    return {row,posts,calls,handle,profile,catalog,stop(){current=false;}};
}
test("history on two devices with the same id and a disconnected peer, older result opens read-only",async()=>{
    const {posts,calls,handle}=fixture();
    await handle({type:"archiveFind",project:"Demo",text:"КЛЮЧЕВОЕ  слово",onlyOld:true});
    const rows=posts.filter(m=>m.type==="archiveHit");
    assert.equal(rows.length,2);
    assert.deepEqual(posts.at(-1).failed,["Offline"]);
    assert.notEqual(rows[0].item.token,rows[1].item.token);
    assert.equal(rows[0].item.archived,true);
    assert.equal(rows[0].item.events[0].at,20000);
    await handle({type:"archiveRead",token:rows[1].item.token});
    assert.equal(posts.at(-1).messages[0].text,"Ключевое слово");
    assert.equal(posts.at(-1).messages[1].text,rows[1].item.machine);
    await handle({type:"archiveRead",token:rows[1].item.token,latest:true});
    assert.equal(posts.at(-1).messages[0].text,"новое");
    await handle({type:"archiveRead",token:rows[1].item.token,older:true});
    assert.equal(posts.at(-1).messages[0].text,"Ключевое слово");
    assert.doesNotMatch(JSON.stringify(posts),/private|C:\\/);
    assert.ok(calls.every(([m])=>["thread/read","thread/list","thread/turns/list"].includes(m)));
});
test("no text read outside date, machine and project selection, scoped handles expire on new search and profile switch",async()=>{
    const {calls,posts,handle,catalog,row}=fixture();
    await handle({type:"archiveFind",host:"a",since:21000,text:"example"});
    assert.equal(posts.at(-1).count,0);
    assert.equal(calls.filter(([m])=>m!=="thread/list").length,0);
    await handle({type:"archiveFind",host:"a"});
    const token=posts.at(-2).item.token;
    await handle({type:"archiveRead",token:row.id});
    assert.equal(posts.at(-1).type,"archiveError");
    await handle({type:"archiveFind",host:"a"});
    const next=posts.at(-2).item.token;
    await handle({type:"archiveRead",token});
    assert.equal(posts.at(-1).type,"archiveError");
    catalog.devices[0].profile=()=>({id:"other"});
    await handle({type:"archiveRead",token:next});
    assert.equal(posts.at(-1).type,"archiveError");
    assert.ok(calls.every(([m])=>m==="thread/list"));
});
test("long search continues on the next page, a repeated cursor never loops",async()=>{
    const {calls,posts,handle,catalog}=fixture();
    const read=catalog.read.bind(catalog);
    let n=0;
    catalog.read=(s,fn)=>read(s,call=>fn(async(m,q)=>{
        if(m!=="thread/turns/list")return call(m,q);
        return {data:[],nextCursor:String(Math.min(++n,36))};
    }));
    await handle({type:"archiveFind",host:"a",text:"absent"});
    assert.equal(posts.at(-1).more,true);
    await handle({type:"archiveMore"});
    assert.equal(posts.at(-1).skipped,1);
    assert.equal(posts.at(-1).more,false);
    assert.equal(calls.filter(([m])=>m==="thread/read").length,37);
});

test("assistant search requires one confirmed computer and a phrase, returns only text excerpts",async()=>{
    const {catalog,calls}=fixture(),{snippets}=require("../lib/archiveMemory");
    await assert.rejects(snippets(catalog,{machine:"other",text:"example"}));
    await assert.rejects(snippets(catalog,{machine:"One",text:""}));
    assert.equal(calls.length,0);
    const hits=await snippets(catalog,{machine:"One",text:"ключевое",project:"Demo"});
    assert.equal(hits.results.length,1);
    assert.equal(hits.results[0].excerpt,"Ключевое слово");
    assert.doesNotMatch(JSON.stringify(hits),/private|token|threadId|Two/);
    assert.ok(calls.every(([m])=>["thread/read","thread/list","thread/turns/list"].includes(m)));
});
