"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {randomUUID}=require("node:crypto");
const {page,Experience,decisionHash}=require("../lib/chatDirectory");
const {Office}=require("../lib/office");
const {activateVersion}=require("../lib/threadHistory");
const {save}=require("../lib/model");
const {buildRecords}=require("../lib/knowledgeSource");
function setup(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-catalog-")),dir=path.join(root,"journal"),cwd=path.join(root,"Garden");
    const s={ready:true,mobile:true},methods=[];
    const map={review:true,installed:["garden","trees","harbor-notes-garden"],routes:[{cwd,skills:["garden","harbor-notes-garden"],learn:true}],
        catalog:[{id:"trees",terms:[],names:["trees"]}]};
    const owner={memory:{dir},projects:{projection:()=>map},clients:new Set([s]),items:[],
        async call(method,p){
            methods.push(method);
            if(method==="account/read")return {account:{type:"chatgpt",id:"synthetic"}};
            assert.equal(method,"thread/list");assert.equal(p.archived,false);
            const i=Number(p.cursor||0);
            return {data:this.items.slice(i,i+2),nextCursor:i+2<this.items.length?String(i+2):null};
        }};
    const host={spec:{id:"local",name:"Test machine",local:true,durable:true},bridge:{connected:true},
        specialists:(cursor,profile)=>page(owner,s,{cursor,profile})};
    const office=new Office(root,{hosts:new Map([["local",host]])});
    const sync=async()=>{await office.catalog.refresh(()=>true,true);assert.equal(office.catalog.state.get("local"),"ok");return office.storage.roles();};
    const chat=(name,more={})=>({id:randomUUID(),name,cwd,...more});
    const link=(old,next)=>{
        save(path.join(dir,old.id,"state.json"),{key:old.id,cwd,next:next.id});
        save(path.join(dir,next.id,"state.json"),{key:next.id,cwd,previous:old.id});
        activateVersion(dir,next.id,{source:old.id});
    };
    t.after(()=>{office.dispose();fs.rmSync(root,{recursive:true,force:true});});
    return {owner,office,s,methods,host,dir,cwd,chat,sync,link,map};
}
test("a confirmed pre-ledger chain is one specialist and an absent recorded head does not revive its parent",async t=>{
    const {dir,cwd,chat,sync,owner}=setup(t);
    const a=chat("First"),b=chat("Second"),c=chat("Third");
    for(const [x,previous,next] of [[a,null,b],[b,a,c],[c,b,null]])save(path.join(dir,x.id,"state.json"),{key:x.id,cwd,previous:previous?.id,next:next?.id});
    owner.items=[a,b,c];
    const roles=await sync();assert.equal(roles.length,1);assert.equal(roles[0].id,c.id);assert.equal(roles[0].chat.versions,2);
    activateVersion(dir,c.id,{source:b.id});
    c.archived=true;assert.deepEqual(await sync(),[]);
    owner.items=[chat(null,{preview:"Sensitive private question"})];
    assert.equal((await sync())[0].title,"Garden");
});
test("explicit prior chats from separate groups never receive work, even after continuing the recipient",async t=>{
    const {dir,chat,sync,owner,link}=setup(t);
    const first=chat("Support"),second=chat("Support II"),target=chat("Support III"),other=chat("Support"),next=chat("Support IV");
    const hash=t=>require("node:crypto").createHash("sha256").update(t.id).digest("hex");
    owner.items=[first,second,other,target];
    save(path.join(dir,"specialist-history.json"),{families:[{current:hash(target),previous:[[hash(first)],[hash(second)]]}]});
    const roles=await sync();assert.equal(roles.length,2);assert.equal(roles.find(r=>r.id===target.id).chat.external,2);
    link(target,next);owner.items.push(next);
    const after=await sync();assert.equal(after.length,2);assert.equal(after.find(r=>r.id===next.id).chat.external,2);
    next.archived=true;assert.deepEqual((await sync()).map(x=>x.id),[other.id]);
});
test("every current chat gets its own target across pages, same titles and projects stay separate",async t=>{
    const {owner,office,methods,chat,sync}=setup(t);
    const first=chat("Pear"),second=chat("Pear"),third=chat("Orchard");
    owner.items=[first,chat("old",{archived:true}),second,third,chat("temp",{ephemeral:true}),chat("hidden",{path:"D:\\archived_sessions\\a.jsonl"})];
    const [a,b]=await Promise.all([sync(),sync()]);
    assert.deepEqual(a,b);assert.equal(a.length,3);assert.equal(new Set(a.map(x=>x.key)).size,3);
    assert.deepEqual(methods,Array(3).fill(["account/read","thread/list"]).flat());
    assert.equal((await office.draft({text:"Pear"},"test",()=>true)).choose.length,2);
    first.archived=true;third.name="Flowers";
    const fresh=chat("New");
    owner.items.push(fresh);
    const rows=await sync();
    assert.equal(rows.length,3);
    assert.equal(rows.find(x=>x.name==="Flowers").key,a.find(x=>x.id===third.id).key);
    assert.ok(rows.some(x=>x.id===fresh.id));
    assert.ok(!rows.some(x=>x.id===first.id));
});
test("compaction, confirmed successor, prior version, restore, archive and per-chat exclusion",async t=>{
    const {owner,office,chat,sync,link}=setup(t);
    const old=chat("First"),next=chat("Next");
    owner.items=[old];
    const [role]=await sync();
    old.updatedAt=Date.now();assert.equal((await sync())[0].key,role.key);
    office.storage.change(()=>[{...role,name:"Manual",aliases:["garden"],automatic:false}]);
    link(old,next);owner.items.push(next);
    const [r]=await sync();
    assert.equal(office.storage.roles().length,1);assert.equal(r.key,role.key);
    assert.equal(r.name,"Manual");assert.equal(r.id,next.id);assert.equal(r.chat.versions,1);
    const visible=office.snapshot(()=>true).roles[0];
    await office.handle({op:"remove",...visible},"trusted",()=>true);
    assert.equal((await sync()).length,0);
    await office.handle({op:"restoreRole",...visible},"trusted",()=>true);
    assert.equal((await sync()).length,1);
    next.archived=true;assert.equal((await sync()).length,0);
    next.archived=false;assert.equal((await sync())[0].id,next.id);
});
test("project skills, prior experience and verified decision backlinks follow the actual chat",async t=>{
    const {owner,chat,sync,link,dir,cwd,map}=setup(t);
    const old=chat("Garden"),next=chat("Garden II"),other=chat("Fruit");
    owner.items=[old,other];link(old,next);owner.items.push(next);
    const values=["Проверить фильтр насоса","Трубка засорилась","Проверена подача воды"];
    const x=new Experience(dir,owner.projects);
    const event=(method,item)=>x.event(old.id,cwd,{method,params:{turn:{id:"a",status:"completed"},item}});
    event("turn/started");
    event("item/completed",{type:"userMessage",content:[{type:"text",text:"trees CONFIDENTIAL"}]});
    event("item/completed",{type:"fileChange",status:"completed",changes:[{path:path.join(cwd,"PROJECT_CONTEXT.md"),diff:"+- pump | "+values.join(" | ")}]});
    event("turn/completed");
    const roles=await sync(),target=roles.find(x=>x.id===next.id);
    assert.deepEqual(target.chat.learned,["trees"]);
    assert.deepEqual(target.chat.decisions,[decisionHash(values)]);
    const {rows}=buildRecords([{topic:"garden",device:"station",values:new Map([["pump",values]])}],[],roles);
    const d=rows.find(x=>x.kind==="decision");
    assert.ok(d.links.includes(rows.find(x=>x.title==="Garden II").id));
    assert.ok(!d.links.includes(rows.find(x=>x.title==="Fruit").id));
    assert.ok(!JSON.stringify(rows).includes("CONFIDENTIAL"));
    map.review=false;map.routes[0].learn=false;assert.deepEqual((await sync()).find(x=>x.id===next.id).chat.learned,[]);
});
test("reject a changed account, cursor loop and late response without committing partial chat pages",async t=>{
    const {owner,chat,sync,office,host,s}=setup(t);
    owner.items=[chat("One"),chat("Two"),chat("Three")];
    const roles=await sync();
    const fn=host.specialists;
    host.specialists=async(...args)=>({...await fn(...args),next:"2"});
    await office.catalog.refresh(()=>true,true);
    assert.equal(office.catalog.state.get("local"),"offline");
    assert.deepEqual(office.storage.roles(),roles);
    await assert.rejects(page(owner,s,{profile:"0".repeat(64)}));
    s.mobile=false;await assert.rejects(page(owner,s,{}));
    s.mobile=true;host.specialists=fn;
    owner.items=[];
    let active=true;
    const work=office.catalog.refresh(()=>active,true);active=false;
    await work;assert.deepEqual(office.storage.roles(),roles);
});
