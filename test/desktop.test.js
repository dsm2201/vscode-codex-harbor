"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID}=require("node:crypto");
const {Catalog,selectItems,applied,row}=require("../lib/deskCatalog");
const {hostKey,reader,remember}=require("../lib/panelRoutes");
const {workspace,preset,normalized,choose,tabId}=require("../lib/deskLayout");

function temp(t){
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-desk-test-"));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return dir;
}
test("a panel is bound to the peer identity even after a reorder, never a fallback",t=>{
    const dir=temp(t),a={name:"First",host:"one"},b={name:"Second",host:"two"};
    const id=randomUUID(),host=hostKey(a);
    const before=reader(dir,[a,b]);
    assert.equal(before.panelHost(id),undefined);
    remember(dir,[{id,host}]);
    assert.equal(before.panelHost(id),1);
    assert.equal(reader(dir,[b,a]).panelHost(id),2);
    assert.throws(()=>reader(dir,[b]).panelHost(id));
    assert.throws(()=>remember(dir,[{id,host:hostKey(b)}]));
    assert.throws(()=>remember(dir,[{id:"../../secrets",host}]));
    const other=randomUUID();
    remember(dir,[{id:other,host:"local"}]);
    assert.equal(reader(dir,[a]).panelHost(other),0);
});
test("only catalog rows are opened, checking ID collisions and device selection",()=>{
    const a=row({id:randomUUID(),name:"Chat 1",cwd:"D:\\work"},"one");
    const b=row({id:randomUUID(),name:"Chat 2",cwd:"D:\\work"},"two");
    const rows=[{data:[a]},{data:[b]}];
    assert.deepEqual(selectItems(rows,[{...a,cwd:"untrusted"},b]),[a,b]);
    for(const input of [[a,a],[{...a,host:"two"}],[a,b,a,b],[]])assert.throws(()=>selectItems(rows,input));
    rows[1].data.push({...a,host:"two"});
    assert.throws(()=>selectItems(rows,[a]));
    assert.equal(row({id:"abc",cwd:"D:\\"},"local"),null);
});
test("wrong directory or stale executable never opens a workspace",t=>{
    const root=temp(t);
    const file=path.join(root,"versions","one","CodexHandoff.exe");
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,"");
    fs.writeFileSync(path.join(root,"rollback.json"),JSON.stringify({file}));
    assert.throws(()=>applied(root,{read:()=>"other"}));
    assert.equal(applied(root,{read:()=>file}),path.dirname(file));
    fs.writeFileSync(path.join(root,"rollback.json"),JSON.stringify({file:path.join(root,"rollback.json")}));
    assert.throws(()=>applied(root,{read:()=>path.join(root,"rollback.json")}));
});
test("VS Code group sizes retain proportions, ignore focus and reset on row count changes",()=>{
    assert.deepEqual(normalized({orientation:0,groups:[{size:600},{size:400,groups:[{size:300},{size:300}]}]}),
        {count:3,layout:preset("panels",3)});
    assert.equal(normalized({orientation:0,groups:[{size:0},{size:600}]}),undefined);
    assert.deepEqual(choose(preset("columns",2),"panels",3),preset("panels",3));
    assert.equal(workspace().settings["workbench.editor.restoreEditors"],false);
    assert.ok(!("chatgpt.cliExecutable" in workspace().settings));
});
test("only the native thread URI is recognised",()=>{
    const id=randomUUID();
    const tab={input:{uri:{scheme:"openai-codex",authority:"route",path:"/local/"+id}}};
    assert.equal(tabId(tab),id);
    tab.input.uri.scheme="file";
    assert.equal(tabId(tab),undefined);
    assert.equal(tabId(undefined),undefined);
});
test("catalog overlaps independent requests and preserves pin order without duplicate lookups",async()=>{
    const c=Object.create(Catalog.prototype),host="local";
    const pins=Array.from({length:3},()=>({host,id:randomUUID()}));
    const order=[],reads=[];
    let active=0,peak=0;
    c.routes=true;
    c.read=(_,fn)=>fn(async(method,p)=>{
        order.push(method);
        if(method==="thread/read"){
            reads.push(p.threadId);
            peak=Math.max(peak,++active);
            if(p.threadId===pins[1].id)await new Promise(r=>setImmediate(r));
            active--;
            return {thread:{id:p.threadId,cwd:"D:\\p"}};
        }
        if(method==="thread/list"){
            await new Promise(r=>setImmediate(r));
            order.push("list ready");
            return {data:[{id:pins[0].id,cwd:"D:\\p"}]};
        }
        return {};
    },1);
    const page=await c.list({id:host},null,[...pins,pins[1],{host:"elsewhere",id:randomUUID()}]);
    assert.ok(order.indexOf("model/list")>=0&&order.indexOf("model/list")<order.indexOf("list ready"));
    assert.deepEqual(reads,pins.slice(1).map(p=>p.id));
    assert.deepEqual(page.data.map(t=>t.id),pins.map(p=>p.id));
    assert.equal(peak,2);
    order.length=0;
    await c.list({id:host},"next",pins);
    assert.deepEqual(order,["thread/list","list ready"]);
});
test("before opening, a wrong thread or changed project stops the whole selection",async()=>{
    const id=randomUUID();
    const c=Object.create(Catalog.prototype);
    c.devices=[{id:"local"}];
    c.assertCurrent=()=>{};
    c.read=(_,fn)=>fn(async()=>({thread:{id,cwd:"work"}}));
    await assert.rejects(c.verify([{host:"local",cwd:"other",id}]));
    await assert.rejects(c.verify([{host:"local",cwd:"work",id:randomUUID()}]));
    await assert.rejects(c.verify([{host:"missing",cwd:"work",id}]));
    await c.verify([{host:"local",cwd:"work",id}]);
});
