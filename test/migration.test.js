"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),crypto=require("node:crypto");
const {execFileSync}=require("node:child_process"),{pathToFileURL}=require("node:url");
const {Owner}=require("../lib/deskHost");
const {ChatProjects}=require("../lib/chatProjects");
const {snapshot,Stream,Receiver,destination,digest,validate,block}=require("../lib/moveFiles");
const history=require("../lib/moveHistory");
const {matches,transfer,describe}=require("../lib/moveCoordinator");
const {readLink,makeLink,Environments,configured}=require("../lib/remoteWorkspace");
const {journal,preview}=require("../lib/taskBoard");
const {row}=require("../lib/deskCatalog");
const uuid=()=>crypto.randomUUID();
function temp(t){
    const base=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-move-"));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:5}));
    const root=path.join(base,"it"),cwd=path.join(root,"example");
    fs.mkdirSync(cwd,{recursive:true});
    const projects=new ChatProjects(base,{home:base,roots:[root]});
    return {base,root,cwd,projects};
}
test("a tree round trips across chunk and file limits with empty and non-ASCII names",async t=>{
    const {cwd,projects,root}=temp(t);
    const sub=path.join(cwd,"файлы");fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub,"cat"),crypto.randomBytes(block*2+18));
    for(let i=0;i<257;i++)fs.writeFileSync(path.join(sub,i+".txt"),"");
    for(const n of ["auth.json",".env.local","db.sqlite","id_rsa","key.pem"])fs.writeFileSync(path.join(cwd,n),"hidden");
    const plan=await snapshot(cwd);assert.equal(plan.excluded,5);assert.equal(plan.files.length,258);
    const stream=new Stream(cwd,plan),recv=await Receiver.start(projects,root,"копия",plan);
    let seq=0,chunk;
    do{
        chunk=await stream.read(seq++);
        await recv.write(chunk);
        await assert.rejects(recv.write(chunk),/sequence/);
    }while(!chunk.done);
    const result=await recv.finish();await recv.discard();
    assert.equal((await snapshot(result)).hash,plan.hash);
    await assert.rejects(destination(projects,root,"копия"),/exists/);
    assert.ok(fs.existsSync(path.join(cwd,".env.local")));
});
test("Git ignores, working modifications and untracked files are handled without copying the repository",async t=>{
    const {cwd}=temp(t);
    const git=(...args)=>execFileSync("git",args,{cwd,windowsHide:true,stdio:"ignore"});
    git("init","-q");
    const write=(n,v)=>fs.writeFileSync(path.join(cwd,n),v);
    write(".gitignore","omit\n");write("keep","old");git("add","keep");
    write("keep","new");write("extra","new");write("omit","ignored");write(".env","omitted");write("auth.ts","export const n = 1");
    const s=await snapshot(cwd);
    assert.equal(s.git,true);assert.deepEqual(s.files.map(x=>x.name),[".gitignore","auth.ts","extra","keep"]);
    assert.equal(s.files.at(-1).hash,digest("new"));
});
test("manifest rejects escapes, ambiguous names, forbidden files, device names, excess size and case collisions",()=>{
    const plan=files=>({files,hash:digest(JSON.stringify(files)),bytes:files.reduce((n,f)=>n+f.size,0)});
    const file=name=>({name,size:0,hash:digest("")});
    for(const n of ["..","foo/../bar","/abs","hello\\there","A:Ads","con.txt","a.","b ","log/.git/config","NUL","aux.prn",".env","foo//bar","a/.ssh/config"])
        assert.throws(()=>validate(plan([file(n)])));
    assert.throws(()=>validate(plan([file("b"),file("B")])));
    assert.throws(()=>validate(plan([{...file("huge"),size:1024**3+1}])));
});
test("a changed file, additional staged material or newly occupied path never replaces an existing directory",async t=>{
    const {root,projects,cwd}=temp(t);
    const src=path.join(cwd,"file");fs.writeFileSync(src,"initial");
    const plan=await snapshot(cwd);
    for(const name of ["changed","extra","taken"]){
        const r=await Receiver.start(projects,root,name,plan);
        if(name==="changed")fs.writeFileSync(src,"mutated");
        await r.write(await new Stream(cwd,plan).read(0));fs.writeFileSync(src,"initial");
        if(name==="extra")fs.writeFileSync(path.join(r.cwd,".env"),"test");
        if(name==="taken")fs.mkdirSync(r.dest);
        await assert.rejects(r.finish(),/changed|exists/);
        await r.discard();assert.equal(fs.existsSync(r.cwd),false);
        if(name==="taken")assert.deepEqual(fs.readdirSync(r.dest),[]);
    }
    fs.linkSync(src,path.join(cwd,"second"));
    await assert.rejects(snapshot(cwd),/link/);
});
test("history contains only visible final text, rejects credentials, pagination loops and mismatched recipients",async t=>{
    const {cwd}=temp(t);
    const chat={id:uuid(),name:"История"};
    const turn={id:uuid(),status:"completed",items:[
        {type:"userMessage",content:[{type:"text",text:"вопрос"},{type:"image",url:"hidden"}]},
        {type:"commandExecution",aggregatedOutput:"hidden"},
        {type:"agentMessage",phase:"commentary",text:"hidden"},
        {type:"agentMessage",text:"ответ"}]};
    const {data}=await history.messages(async()=>({data:[turn]}),chat);
    const src=history.transcript(data,cwd);
    assert.ok(src.includes("вопрос")&&src.includes("ответ")&&!src.includes("hidden"));
    await assert.rejects(history.messages(async()=>({data:[turn],nextCursor:"loop"}),chat),/history/);
    await assert.rejects(history.importThread(async()=>({thread:{id:chat.id,cwd}}),cwd,data,cwd,assert.fail),/import/);
    assert.deepEqual(fs.readdirSync(cwd),[]);
    data.turns[0].lines[0].text="github_"+"pat_"+"a".repeat(60);
    assert.throws(()=>history.transcript(data,cwd),/sensitive/);
});
function pair(){
    const log=[],records=[];
    function make(machine){
        return {id:machine,name:machine,user:"user",machine,async call(p){
            log.push([machine,p.op]);
            if(p.op==="prepare")return {project:{machine,user:"user",cwd:p.cwd},title:"Example",turns:2};
            if(p.op==="lock")return {data:{privateText:"test-only"}};
            if(p.op==="import"){this.created=uuid();return {id:this.created,title:"Example",cwd:"anchor"};}
            if(["archive","restore"].includes(p.op))return {id:this.source};
            if(p.op==="rollbackTarget")return {id:this.created};
            return {};
        }};
    }
    const a=make("first"),b=make("second");
    function job(source,destination){
        source.source=uuid();
        const chat={id:source.source,cwd:"folder",title:"Example",project:{machine:source.machine,user:source.user,cwd:"folder"}};
        return {source,chat,destination,projectHost:source,mode:"ssh"};
    }
    return {jobs:[job(a,b),job(b,a)],a,b,log,records,options:{ask:async()=>true,record:r=>records.push(r)}};
}
test("a standalone move phrase is distinct from a quote, a question or ambiguous destination",()=>{
    const {moveTarget}=require("../lib/deskActivity");
    const devices=[{id:"a",name:"Laptop"},{id:"b",name:"Online"},{id:"c",name:"PC 2"}];
    const request=text=>moveTarget([{type:"text",text}],devices);
    assert.equal(request("Перенеси чат на ноутбук."),"a");
    assert.equal(request("перенеси этот чат на PC 2!"),"c");
    assert.equal(request("Перенеси чат на другой"),"unknown");
    devices.push({id:"d",name:"Ноут"});
    assert.equal(request("Перенеси чат на ноутбук"),"unknown");
    for(const text of ["Пример, перенеси чат на ноутбук","«перенеси чат на ноутбук»","Перенеси чат на ноутбук?",
        "перенеси чат на ноутбук\nпотом открой","перенеси чат на C:/tmp"])assert.equal(request(text),undefined);
    assert.equal(moveTarget([{type:"text",text:"перенеси чат на PC 2"},{type:"image"}],devices),undefined);
});
test("interrupted turns and late completion do not authorize a subsequent move",()=>{
    const {activity}=require("../lib/deskActivity");
    const live=activity(".",()=>{},{}),key=uuid();
    const complete=(id,status)=>live.event("local",key,{method:"turn/completed",params:{turn:{id,status}}});
    live.note("local",key,"working","one");
    live.move("local",key,"one","other");
    complete("one","interrupted");
    assert.equal(live.rows.get(key).move.completed,false);
    live.note("local",key,"working","two");complete("one","completed");
    assert.equal(live.rows.get(key).move,undefined);
    assert.equal(live.rows.get(key).turn,"two");
    complete("two","completed");live.move("local",key,"two","other");
    assert.equal(live.rows.get(key).move.completed,true);
});
test("phrase copies to a new project by default and reuses a project already on the destination",()=>{
    const {phraseJob}=require("../lib/taskBoard");
    const {jobs:[job],a,b}=pair();
    a.rows=[job.chat];b.roots=["root"];
    const request={source:a.id,id:job.chat.id,target:b.id,head:"first"};
    const copy=phraseJob(request,[a,b]);
    assert.equal(copy.mode,"copy");assert.equal(copy.name,"folder");
    job.chat.project.machine=b.machine;
    assert.equal(phraseJob(request,[a,b]).mode,"ssh");
    assert.throws(()=>phraseJob({...request,target:"unknown"},[a,b]),/unknown/);
    assert.throws(()=>phraseJob({...request,target:a.id},[a,b]),/here/);
    job.chat.running=true;
    assert.throws(()=>phraseJob(request,[a,b]),/busy/);
});
test("a newer answer invalidates a deferred request before any lock, publish, import or archive",async()=>{
    const {jobs:[job],log,options}=pair();
    await assert.rejects(transfer([{...job,head:"older-turn"}],{...options,ask:assert.fail}),/changed/);
    assert.deepEqual(log.map(r=>r[1]),["prepare","release"]);
});
test("the originating chat uses a verified preview, writes a local receipt and offers exactly one continuation",async t=>{
    const {boardController}=require("../lib/taskBoard");
    const {base}=temp(t);
    const {jobs:[job],a,b,log}=pair();
    const head=uuid(),openings=[],notifications=[];
    const chat=job.chat;
    chat.project={machine:b.machine,user:b.user,cwd:"anchor"};
    a.rows=[chat];b.rows=[];
    const call=a.call.bind(a);
    a.call=async p=>{
        const reply=await call(p);
        if(p.op==="prepare")return {...reply,head,project:chat.project};
        return reply;
    };
    const request={id:chat.id,source:a.id,target:b.id,dir:base,head};
    let allow=false,completed=0;
    const window={
        withProgress:(opts,fn)=>fn({report(){}}),
        async showWarningMessage(question,opts,yes){
            assert.equal(opts.modal,true);assert.match(opts.detail,/first → second/);
            assert.ok(!log.some(r=>r[1]==="lock"));
            if(allow)return yes;
        },
        async showInformationMessage(message,button){notifications.push(message);return button;}
    };
    const controller=boardController({window,workspace:{isTrusted:true,getConfiguration:()=>({get:()=>true})},ProgressLocation:{}},
        {globalStorageUri:{fsPath:base}},{},{active:()=>true,completed:()=>completed++,open:t=>openings.push(t)},{
            CatalogType:class{dir=base;devices=[a,b];close(){}},
            connectHost:async(_,h)=>Object.assign(h,{close(){},check(){}})
        });
    await controller.afterReply(request);
    assert.equal(journal(base).list().length,0);assert.equal(completed,0);
    allow=true;
    await controller.afterReply(request);
    const [receipt]=journal(base).list();
    assert.equal(receipt.via,"chat");assert.equal(receipt.phase,"done");assert.equal(receipt.legs[0].archived,true);
    assert.equal(completed,1);assert.equal(openings.length,1);assert.equal(openings[0].id,b.created);
    assert.equal(notifications.length,1);assert.match(notifications[0],/в архиве/);
    assert.equal(log.filter(v=>v[1]==="import").length,1);
});
test("cancel before locking transfers no text and makes no changes",async()=>{
    const {jobs,log,options,records}=pair();
    const result=await transfer(jobs,{...options,ask:async legs=>{assert.match(preview(legs,true),/SSH/);return false;}});
    assert.equal(result,undefined);assert.equal(records.length,0);
    assert.ok(log.every(([,op])=>["prepare","project","route","release"].includes(op)));
});
test("only verified targets permit archiving and the journal contains no text",async()=>{
    const {jobs,log,options,records}=pair();
    const result=await transfer(jobs,options);
    assert.equal(result.length,2);
    assert.equal(log.slice(0,log.findIndex(r=>r[1]==="archive")).filter(r=>r[1]==="verify").length,4);
    assert.equal(records.at(-1).phase,"done");assert.ok(!JSON.stringify(records).includes("test-only"));
    assert.deepEqual(result.map(r=>r.chat.host),["second","first"]);
});
test("source with an uncertain archive retains a verified continuation without message replay",async()=>{
    const {jobs,log,options,b,records}=pair(),call=b.call.bind(b);
    b.call=async p=>{if(["archive","restore"].includes(p.op))throw Error("connection");return call(p);};
    await assert.rejects(transfer(jobs,options),/uncertain/);
    assert.equal(log.filter(v=>v[1]==="import").length,2);
    assert.equal(log.filter(v=>v[1]==="rollbackTarget").length,0);
    assert.equal(records.at(-1).phase,"review");
});
test("an ambiguous import is never retried, no source is archived",async()=>{
    const {jobs,log,options,b,records}=pair(),call=b.call.bind(b);
    b.call=async p=>{const r=await call(p);if(p.op==="import")throw Error("lost");return r;};
    await assert.rejects(transfer(jobs,options),/uncertain/);
    assert.equal(log.filter(v=>v[1]==="import").length,1);
    assert.ok(!log.some(v=>v[1]==="archive"));assert.equal(records.at(-1).phase,"review");
});
test("the source can still be active while a timed-out archive is in flight",async t=>{
    const {base,cwd,projects}=temp(t);
    const owner=new Owner(assert.fail,path.join(base,"journal"),projects),id=uuid(),s={};
    const step={tx:uuid(),ids:[],source:{id,cwd,attempted:true},s};
    const worker=owner.migration;worker.lock(s,step,id);
    worker.call=async()=>({thread:{id,cwd,archived:false}});
    await assert.rejects(worker.step(step,{op:"restore"}),/uncertain/);
    step.source.rejected=true;
    assert.deepEqual(await worker.step(step,{op:"restore"}),{id});
    await worker.release(s,step);
});
test("busy, queued, stale and unsaved threads are rejected before transfer",async t=>{
    const {base,cwd,projects}=temp(t),id=uuid(),head=uuid();
    const owner=new Owner(assert.fail,path.join(base,"journal"),projects),worker=owner.migration;
    const thread={id,cwd,status:{type:"notLoaded"}},queue={data:[{}]};
    worker.call=async method=>method==="thread/read"?{thread}:method==="thread/queue/list"?queue:{data:[{id:head,status:"completed"}]};
    await assert.rejects(worker.idle(id,cwd),/busy/);
    queue.data=[];thread.ephemeral=true;await assert.rejects(worker.idle(id,cwd),/changed/);
    thread.ephemeral=false;await assert.rejects(worker.idle(id,cwd,uuid()),/changed/);
    owner.active.set(id,uuid());await assert.rejects(worker.idle(id,cwd),/busy/);
    owner.active.clear();assert.equal((await worker.idle(id,cwd,head)).head,head);
});
test("mode selection separates the Codex PC from the project, validates identity, and respects archive settings",async()=>{
    const {jobs,options,log,a,b}=pair(),v=jobs[0];
    assert.equal(describe(v).target,b);assert.equal(describe(v).files,a);
    assert.equal(describe({...v,mode:"copy"}).files,b);
    assert.equal(describe({...v,mode:"project"}).target,a);
    assert.equal(describe({...v,mode:"project"}).files,b);
    assert.ok(!matches({...a,user:"other"},a));
    assert.throws(()=>describe({...v,destination:a}),/route/);
    for(const state of ["moving","working","waiting","route"])assert.throws(()=>describe({...v,chat:{...v.chat,state}}),/busy/);
    await transfer([v],{...options,archive:false});
    assert.ok(!log.some(v=>v[1]==="archive"||v[1]==="read"||v[1]==="write"));
});
test("remote commands never fall back to a local workspace after loss of SSH, even after restart",async t=>{
    const {base,projects,cwd}=temp(t),threadId=uuid();
    const anchor=makeLink(projects,{machine:"other",user:"test",name:"Remote",cwd});
    const entry=row({id:threadId,cwd:anchor},"local",path.join(base,"journal"),projects);
    assert.match(entry.project,/SSH · Remote · example/);
    const sent=[];
    const owner=new Owner(m=>sent.push(m),path.join(base,"journal"),projects);
    owner.metadata.set(threadId,{cwd:anchor});
    owner.migration.env.connect=async()=>{throw Error("tunnel");};
    await assert.rejects(owner.call("turn/start",{threadId,cwd}),/turn\/start/);
    await assert.rejects(owner.call("thread/queue/add",{threadId}),/queue/);
    assert.equal(sent.length,0);
    const newOwner=new Owner(m=>sent.push(m),path.join(base,"two"),projects);
    require("../lib/model").save(owner.migration.path(threadId),{cwd:anchor});
    fs.unlinkSync(path.join(projects.dir,"ssh",path.basename(anchor)+".json"));
    assert.throws(()=>readLink(projects,anchor),/route/);
    await assert.rejects(newOwner.call("turn/start",{threadId,cwd}),/turn\/start/);
    assert.equal(sent.length,0);assert.throws(()=>configured({machine:"unknown"},base),/reverse/);
});
test("nested SSH tunnels select the pipe-compatible client without relaxing peer checks or forwarding credentials",()=>{
    const {tunnelTransport}=require("../lib/remoteWorkspace");
    const {sshExe}=require("../lib/transport");
    const peer={host:"example.invalid",port:22,user:"dev"};
    const env={SSH_CONNECTION:"test",ProgramFiles:path.resolve("programs")};
    const select=(e,exists=true)=>tunnelTransport(peer,".",e,()=>exists);
    const direct=select({}),nested=select(env);
    assert.equal(direct.exe,sshExe);
    assert.equal(nested.exe,path.join(env.ProgramFiles,"Git","usr","bin","ssh.exe"));
    assert.equal(select(env,false).exe,sshExe);
    assert.equal(select({...env,HOME:"other"}).exe,sshExe);
    assert.deepEqual(nested.args,direct.args);
    assert.equal(nested.args.at(-1),peer.host);
    for(const flag of ["StrictHostKeyChecking=yes","ForwardAgent=no","ClearAllForwardings=yes","BatchMode=yes"])
        assert.ok(nested.args.includes(flag));
    assert.ok(!nested.args.some(s=>["-D","-R","-L"].includes(s)));
    assert.throws(()=>tunnelTransport({...peer,serverKey:true},"."),/reverse/);
});
test("one tunnel per active environment checks remote working directory and isolates local chats",async t=>{
    const {base,projects,cwd}=temp(t);
    let opens=0,dir=cwd;
    const owner={call:async m=>m==="environment/info"?{cwd:pathToFileURL(dir).href}:{status:"ready"}};
    const env=new Environments(owner,async()=>({id:"test"+(++opens),alive:true,stop(){this.alive=false;}}));
    const link={machine:"peer",user:"user",cwd};
    await Promise.all([env.connect(link),env.connect(link)]);assert.equal(opens,1);
    dir=base;await assert.rejects(env.connect(link),/tunnel/);env.close();
    const sent=[];
    const o=new Owner(m=>sent.push(m),path.join(base,"journal"),projects);
    o.migration.env.enabled=true;
    o.send({method:"thread/start",params:{cwd}});
    assert.deepEqual(sent[0].params.environments,[{environmentId:"local",cwd,runtimeWorkspaceRoots:[cwd]}]);
});
test("locks exclude concurrent owners and release on disconnect, without blocking a second chat",async t=>{
    const {base,projects}=temp(t);
    const create=()=>new Owner(assert.fail,path.join(base,uuid()),projects);
    const a=create(),b=create(),s={},step={ids:[],tx:uuid(),s},id=uuid();
    a.migration.operations.set(step.tx,step);
    a.migration.lock(s,step,id);assert.ok(b.migration.reserved(id));
    assert.equal(b.migration.reserved(uuid()),false);
    assert.throws(()=>b.migration.lock({}, {tx:uuid(),ids:[]},id),/locked/);
    a.leave(s);assert.equal(b.migration.reserved(id),false);
    const history=journal(base);
    history.record({id:step.tx,time:1,phase:"importing",legs:[]});
    assert.equal(journal(base).list()[0].phase,"importing");
});
