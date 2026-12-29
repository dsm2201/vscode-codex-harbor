"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {test}=require("node:test"),assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {ChatProjects,safeName,same}=require("../lib/chatProjects");
const {Owner}=require("../lib/deskHost");
const {chooseProject}=require("../lib/projectPicker");

function fixture(t){
    const home=fs.mkdtempSync(path.join(os.tmpdir(),"rdp-projects-"));
    t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
    const root=path.join(home,"it"),memory=path.join(home,"history");
    const a=path.join(root,"ExamplePlanner"),b=path.join(root,"Sample"),c=path.join(root,"demo-chat");
    const skillFolder=name=>path.join(home,".agents","skills",name);
    for(const dir of [a,b,c,path.join(home,".share-codex-skills")])fs.mkdirSync(dir,{recursive:true});
    const items=[{cwd:a,id:"example-planner"},{cwd:b,id:"sample"},{cwd:c,id:"demo-chat-desktop"}];
    for(const name of ["project-continuity",...items.map(i=>i.id)]){
        fs.mkdirSync(skillFolder(name),{recursive:true});fs.writeFileSync(path.join(skillFolder(name),"SKILL.md"),"name: "+name);
    }
    const projects=new ChatProjects(home,{home,roots:[root]});
    fs.writeFileSync(projects.map,JSON.stringify({version:1,items}));
    const sent=[],out=[],key=randomUUID(),other=randomUUID(),owner=new Owner(m=>sent.push(m),memory,projects);
    function client(mobile=false){
        const s={writable:true,write:m=>out.push(JSON.parse(m)),mobile};
        owner.join(s);s.ready=true;return s;
    }
    const ui=client(true),s=client();
    const dispatch=(method,params)=>owner.fromClient(s,{method,params,id:randomUUID()});
    const response=(result,i=sent.length-1)=>owner.fromCodex({id:sent[i].id,result});
    return {home,root,memory,a,b,c,projects,owner,s,ui,dispatch,response,sent,out,key,other,skillFolder};
}
const turn=(threadId,cwd,text="test")=>({threadId,cwd,runtimeWorkspaceRoots:[cwd],input:[{type:"text",text,text_elements:[]}],
    clientUserMessageId:randomUUID(),sandboxPolicy:{type:"readOnly"},additionalContext:{other:{kind:"untrusted",value:"test"}}});
test("two tabs on the same Explorer use separate folders, skill paths and original request IDs",t=>{
    const f=fixture(t);
    f.projects.bind(f.key,f.a,f.b);
    f.projects.bind(f.other,f.a,f.c);
    const first=turn(f.key,f.a);
    f.dispatch("turn/start",first);f.dispatch("turn/start",turn(f.other,f.a));f.dispatch("turn/start",first);
    assert.equal(f.sent.length,2);
    const p=f.sent[0].params,q=f.sent[1].params;
    assert.equal(p.cwd,f.b);assert.deepEqual(p.runtimeWorkspaceRoots,[f.b]);
    assert.deepEqual(p.input.map(i=>i.name||i.text),["project-continuity","sample","test"]);
    assert.equal(p.input[1].path,path.join(f.skillFolder("sample"),"SKILL.md"));
    assert.deepEqual(p.additionalContext,first.additionalContext);assert.equal(p.clientUserMessageId,first.clientUserMessageId);
    assert.deepEqual(p.sandboxPolicy,first.sandboxPolicy);assert.deepEqual(p.input.slice(2),first.input);
    assert.equal(q.cwd,f.c);assert.equal(q.input[1].name,"demo-chat-desktop");assert.ok(f.out.at(-1).error);
});
test("first Desk turn ignores Explorer, resolves only a unique explicit project and survives a restart",t=>{
    const f=fixture(t);
    f.dispatch("thread/start",{cwd:f.a,ephemeral:false});
    const neutral=f.sent[0].params.cwd;
    assert.equal(path.basename(neutral),".handoff-chats");
    assert.deepEqual(f.sent[0].params.runtimeWorkspaceRoots,[neutral]);
    f.response({thread:{id:f.key,cwd:neutral}});
    f.dispatch("turn/start",turn(f.key,f.a,"Проект: Demo Chats Desktop\nпродолжаем"));
    assert.equal(f.sent[1].params.cwd,f.c);assert.equal(f.owner.metadata.get(f.key).cwd,f.c);
    assert.ok(f.out.some(m=>m.method==="handoff/project"));
    const next=new ChatProjects(f.home,{home:f.home,roots:[f.root]});
    assert.equal(next.cwd(f.key,neutral),f.c);
    assert.equal(next.prepare("thread/resume",{threadId:f.key,cwd:f.a}).cwd,f.c);
    assert.throws(()=>next.cwd(f.key,f.a));
});
test("no silent routing by title, quote or ambiguous partial matching",t=>{
    const f=fixture(t);
    const resolve=text=>f.projects.resolve([{type:"text",text}]);
    assert.equal(resolve("Вспомни Sample\nПроект: Sample"),undefined);
    assert.throws(()=>resolve("Проект: неизвестно"));
    fs.mkdirSync(path.join(f.root,"Sam-ple"));assert.throws(()=>resolve("Проект: Sample"));
    assert.equal(resolve("Проект: "+f.b),f.b);
    assert.equal(f.projects.binding(f.key),undefined);
});
test("live binding waits for idle and empty queue, updates the owner and previous viewers, no turn is sent",async t=>{
    const f=fixture(t);
    f.owner.metadata.set(f.key,{cwd:f.a});f.owner.link(f.s,f.key);
    const request={threadId:f.key,previous:f.a,cwd:f.b};
    const pending=f.owner.project(f.ui,"handoff/project/bind",request);
    await assert.rejects(f.owner.project(f.ui,"handoff/project/bind",request));
    f.dispatch("turn/start",turn(f.key,f.a));assert.equal(f.sent.length,1);assert.ok(f.out.at(-1).error);
    f.response({thread:{id:f.key,cwd:f.a,status:{type:"idle"}}});
    await new Promise(resolve=>setImmediate(resolve));f.response({data:[]});
    await new Promise(resolve=>setImmediate(resolve));f.response({});
    assert.equal((await pending).cwd,f.b);
    assert.deepEqual(f.sent.map(m=>m.method),["thread/read","thread/queue/list","thread/settings/update"]);
    assert.equal(f.sent[2].params.cwd,f.b);
    assert.equal(f.owner.metadata.get(f.key).cwd,f.b);
    assert.equal(f.out.at(-1).method,"handoff/project");
});
test("active turn, queue, pending transfer or wrong host prevents rebinding",async t=>{
    const f=fixture(t);
    const request={threadId:f.key,previous:f.a,cwd:f.b};
    await assert.rejects(f.owner.project(f.s,"handoff/project/bind",request));
    for(const why of ["active","queue","intent","stale"]){
        f.owner.call=async m=>m==="thread/read"?{thread:{id:f.key,cwd:why==="stale"?f.c:f.a,status:{type:why==="active"?"active":"idle"}}}:{data:why==="queue"?[{}]:[]};
        if(why==="intent")f.owner.memory.rows.set(f.key,{key:f.key,cwd:f.a,intent:{id:f.other}});
        await assert.rejects(f.owner.project(f.ui,"handoff/project/bind",request));
        f.owner.memory.rows.clear();
        assert.equal(f.projects.binding(f.key),undefined);
    }
});
test("journal migration retains history and passes binding to the successor without altering summary input",t=>{
    const f=fixture(t);
    if(process.platform!=="win32")return;
    const d=f.owner.memory.watch({id:f.key,cwd:f.a});d.tasks.push("done");f.owner.memory.store(d);
    f.projects.bind(f.key,f.a,f.b);
    const journal=f.owner.memory.watch({id:f.key,cwd:f.b});
    assert.deepEqual(journal.tasks,["done"]);assert.equal(journal.cwd,f.b);
    assert.throws(()=>f.owner.memory.watch({id:f.key,cwd:f.c}));
    f.projects.inherit(f.key,{id:f.other,cwd:f.b});
    assert.equal(f.projects.binding(f.other).cwd,f.b);
    assert.throws(()=>f.projects.inherit(f.key,{id:randomUUID(),cwd:f.a}));
});
test("reopening an older source keeps the completed claim and never replays the previous handoff",t=>{
    if(process.platform!=="win32")return;
    const f=fixture(t),m=f.owner.memory;
    const d=m.watch({id:f.key,cwd:f.a});d.high=true;d.next=f.other;m.store(d);
    const claim=m.claim(d);fs.writeFileSync(claim,"old");
    const n=m.watch({id:f.other,cwd:f.a});n.previous=f.key;m.store(n);
    f.projects.bind(f.key,f.a,f.b);
    const changed=m.watch({id:f.key,cwd:f.b});
    assert.equal(changed.high,false);assert.equal(changed.lastCompleted,f.other);
    assert.equal(changed.next,undefined);assert.notEqual(m.claim(changed),claim);
    assert.equal(fs.readFileSync(claim,"utf8"),"old");assert.equal(n.cwd,f.a);
    assert.equal(f.sent.length,0);
});
test("explicit folder creation is confined to the approved it root",t=>{
    const f=fixture(t);
    for(const n of ["..","../Other","..\\Other","a:stream","CON","com2.txt"," архив","a.","archive","split-1.0.0","x\n","NUL"])
        assert.equal(safeName(n),false,n);
    assert.throws(()=>f.projects.create(f.home,"Other"));
    assert.throws(()=>f.projects.create(f.root,"Sample"));
    const outside=path.join(f.home,"outside");fs.mkdirSync(outside);
    const link=path.join(f.root,"linked");fs.symlinkSync(outside,link,"junction");
    assert.throws(()=>f.projects.bind(f.key,f.a,link));
    assert.equal(f.projects.create(f.root,"Проект 2"),path.join(f.root,"Проект 2"));
    assert.throws(()=>f.projects.bind("../file",f.a,f.b));
});
test("removed target blocks new work without losing other history or inheriting Explorer",t=>{
    const f=fixture(t);
    f.projects.bind(f.key,f.a,f.b);fs.rmdirSync(f.b);
    f.dispatch("turn/start",turn(f.key,f.a));
    assert.equal(f.sent.length,0);assert.ok(f.out.at(-1).error);
    assert.equal(f.projects.result("thread/list",{data:[{id:f.key,cwd:f.a},{id:f.other,cwd:f.c}]}).data[1].cwd,f.c);
});
test("new project chat uses one start and a history read without sending a placeholder message",async t=>{
    const f=fixture(t);
    const p=f.owner.project(f.ui,"handoff/project/new",{root:f.root,name:"Project2"});
    const cwd=path.join(f.root,"Project2");
    assert.equal(f.sent[0].params.cwd,cwd);f.response({thread:{id:f.key,cwd}});
    await new Promise(resolve=>setImmediate(resolve));f.response({thread:{id:f.key,cwd,turns:[]}});
    assert.equal((await p).id,f.key);
    assert.deepEqual(f.sent.map(m=>m.method),["thread/start","thread/read"]);
    assert.equal(f.projects.binding(f.key).cwd,cwd);
});
test("a click on a different tab while choosing a folder cancels the pending change",async t=>{
    const f=fixture(t),active={id:f.key,cwd:f.a,host:"local",title:"test"};
    let current=true,reads=0;
    const catalog={assertCurrent(){},async read(){reads++;return f.projects.list();}};
    const vscode={workspace:{isTrusted:true},window:{showQuickPick:async items=>items[0],showWarningMessage:async()=>{current=false;return "Привязать";}}};
    await assert.rejects(chooseProject(vscode,{active,rows:[{id:"local",name:"test"}],catalog,current:()=>current},"bind"));
    assert.equal(reads,1);
    assert.equal(same("\\\\?\\D:\\it\\One","d:\\it\\One"),true);
});

test('local context aliases and DevSync checkouts never shadow a live project',t=>{
    const f=fixture(t),pm=f.projects,copy=path.join(f.root,'DevSync','Sample');
    fs.mkdirSync(copy,{recursive:true});
    for(const n of ['HANDOFF.md','AGENTS.md'])fs.writeFileSync(path.join(copy,n),'fixture');
    const req=n=>pm.resolve([{type:'text',text:'Проект: '+n}]);
    assert.equal(req('Sample'),f.b);
    assert.equal(req('DevSync/Sample'),copy);
    assert.equal(pm.context(copy).context,'HANDOFF.md');
    assert.equal(pm.context(f.b).skill,'sample');
    fs.mkdirSync(path.join(f.b,'.ai'));
    fs.writeFileSync(path.join(f.b,'.ai/PROJECT_CONTEXT.md'),'not forwarded');
    assert.equal(pm.context(f.b).context,'.ai/PROJECT_CONTEXT.md');
    assert.equal(JSON.stringify(pm.context(f.b)).includes('not forwarded'),false);
    fs.writeFileSync(path.join(f.b,'PROJECT_CONTEXT.md'),'main');
    assert.equal(pm.context(f.b).context,'PROJECT_CONTEXT.md');
    assert.equal(pm.context(path.dirname(copy)),undefined);
    assert.equal(pm.list().items.some(x=>x.cwd===path.dirname(copy)),false);
});

test("nested components use a declared context only when the exact local mapping agrees",t=>{
    const f=fixture(t),pm=f.projects,sub=path.join(f.b,"Component");
    fs.mkdirSync(sub);
    fs.writeFileSync(pm.map,JSON.stringify({version:1,items:[{cwd:sub,id:'sample'}]}));
    const file=path.join(f.b,'PROJECT_CONTEXT.md');
    for(const id of ['other','sample']){
        fs.writeFileSync(file,'<!-- handoff-project:v1 -->\n| `Component` | `$'+id+'` |\n<!-- /handoff-project -->');
        assert.equal(pm.context(sub).context,id==='other'?null:file);
        assert.equal(pm.context(sub).rules,null);
    }
});

test("short names collapse only components with one shared context, never a separate checkout",t=>{
    const f=fixture(t),pm=f.projects,child=path.join(f.b,"Sample");
    fs.mkdirSync(child);
    fs.writeFileSync(pm.map,JSON.stringify({version:1,items:[{cwd:f.b,id:"sample"},{cwd:child,id:"sample"}]}));
    const key=()=>pm.resolve([{type:"text",text:"Проект: Sample"}]);
    assert.throws(key,/choose/);
    fs.writeFileSync(path.join(f.b,"PROJECT_CONTEXT.md"),"<!-- handoff-project:v1 -->\n| `Sample` | `$sample` |\n<!-- /handoff-project -->");
    assert.equal(key(),f.b);
    fs.writeFileSync(path.join(child,"PROJECT_CONTEXT.md"),"own");
    assert.throws(key,/choose/);
    assert.equal(pm.resolve([{type:"text",text:"Проект: "+child}]),child);
});
test("empty parent around a nested project and a directory of plain documents stay out of project lookup",t=>{
    const f=fixture(t),pm=f.projects,p=path.join(f.root,"Tools"),child=path.join(p,"Tools"),other=path.join(f.root,"1");
    for(const dir of [child,path.join(p,".git"),other])fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(other,"doc.xml"),"");
    fs.writeFileSync(pm.map,JSON.stringify({version:1,items:[{cwd:child,id:"sample"}]}));
    assert.equal(pm.resolve([{type:"text",text:"Проект: Tools"}]),child);
    assert.equal(pm.list().items.some(i=>i.cwd===other),false);
    fs.writeFileSync(path.join(p,"README.md"),"real project");
    assert.throws(()=>pm.resolve([{type:"text",text:"Проект: Tools"}]),/choose/);
});
