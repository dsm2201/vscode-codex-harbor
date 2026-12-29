"use strict";
// Two independent real Codex installations (same binary, private homes).
// No credentials, real projects, model calls, user extension hosts or live owners.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawn}=require("node:child_process"),{createInterface}=require("node:readline");
const {randomUUID}=require("node:crypto"),assert=require("node:assert/strict");
const {Owner}=require("../lib/deskHost"),{ChatProjects}=require("../lib/chatProjects");
const {transfer}=require("../lib/moveCoordinator"),{importThread,messages}=require("../lib/moveHistory");
const exe=process.argv[2],temp=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-exchange-"));
const children=[];
async function launch(name){
    const home=path.join(temp,name),root=path.join(home,"it");
    fs.mkdirSync(root,{recursive:true});
    const env={SystemRoot:process.env.SystemRoot,Path:process.env.Path,TEMP:home,TMP:home,APPDATA:home,LOCALAPPDATA:home,
        USERPROFILE:home,HOME:home,CODEX_HOME:home,CODEX_SQLITE_HOME:home,HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1"};
    const child=spawn(exe,["-c","analytics.enabled=false","app-server"],{env,cwd:home,windowsHide:true});
    const closed=new Promise(resolve=>child.once("close",resolve));
    children.push({child,closed});child.stderr.resume();
    const projects=new ChatProjects(home,{roots:[root],home});
    const owner=new Owner(m=>{assert.notEqual(m.method,"turn/start");child.stdin.write(JSON.stringify(m)+"\n");},path.join(home,"journal"),projects);
    createInterface({input:child.stdout}).on("line",line=>owner.fromCodex(JSON.parse(line)));
    let serial=0;
    const pending=new Map();
    const s={writable:true,write(line){
        const m=JSON.parse(line);
        if(m.id!==undefined&&!m.method)pending.get(m.id)?.(m);
    }};
    owner.join(s);
    const rpc=(method,params)=>new Promise((resolve,reject)=>{
        const id=++serial,deadline=setTimeout(()=>reject(Error("timeout "+method)),35000);
        pending.set(id,m=>{
            pending.delete(id);clearTimeout(deadline);
            if(m.error)reject(Error(method+" failed"));else resolve(m.result);
        });
        owner.fromClient(s,{method,id,params});
    });
    await rpc("initialize",{clientInfo:{name:"handoff_desk",version:"0.1"},capabilities:{experimentalApi:true}});
    owner.fromClient(s,{method:"initialized"});
    const call=async p=>{
        const r=await rpc("handoff/move",p);
        if(r.error)throw Error(p.op+" "+r.error);
        return r.value;
    };
    const board=await call({op:"board"});
    // Both have the same physical hostname on this runner. Represent the
    // endpoints separately to the coordinator. Keep actual local paths.
    const real=board.machine;
    const endpoint={name,root,home,owner,projects,real,user:board.user,id:name,machine:name,
        async checkExecutor(){
            const lib=require.resolve("../lib/executorSocket");
            const wrapper='const {spawn}=require("node:child_process");require(process.argv[1]).serveStdio(spawn(process.argv[2],["exec-server","--listen","stdio"],{windowsHide:true,stdio:["pipe","pipe","ignore"]}))';
            const proc=spawn(process.execPath,["-e",wrapper,lib,exe],{cwd:root,env,windowsHide:true});
            const end=new Promise(resolve=>proc.once("close",resolve));
            children.push({child:proc,closed:end});proc.stderr.resume();
            const session=await require(lib).adapter(proc);
            const envs=new (require("../lib/remoteWorkspace").Environments)(owner,async()=>session);
            try{
                const link={machine:name,user:board.user,cwd:root};
                const [r]=await envs.connect(link);
                assert.equal(r.cwd,root);
                console.log("OK · authenticated local adapter and native exec-server via standard input/output");
            }finally{envs.close();await end;}
        },
        async call(p){
            const r=await call(p.op==="route"?{...p,project:{...p.project,machine:real}}:p);
            if(p.op==="prepare"&&r.project.machine===real)r.project.machine=name;
            return r;
        },
        async rows(){
            const {rows}=await call({op:"board"});
            for(const r of rows)if(r.project.machine===real)r.project.machine=name;
            return rows;
        },
        async stop(){owner.leave(s);child.stdin.end();await closed;}
    };
    return endpoint;
}
async function seed(e){
    const cwd=path.join(e.root,e.name);
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd,"example.txt"),e.name);
    fs.writeFileSync(path.join(cwd,".env"),"mock");
    const data={id:randomUUID(),title:"Discussion "+e.name,turns:Array.from({length:15},(_,i)=>({
        id:randomUUID(),at:Date.now()-20000+i*1000,lines:[{role:"user",text:"ask "+i},{role:"assistant",text:"answer "+i}]}))};
    const t=await importThread(e.owner.call.bind(e.owner),path.join(e.home,"input"),data,cwd,()=>{});
    const row=(await e.rows()).find(r=>r.id===t.id);
    assert.ok(row);
    return row;
}
async function main(){
    const a=await launch("alpha"),b=await launch("beta");
    const x=await seed(a),y=await seed(b);
    const jobs=[{source:a,chat:x,projectHost:a,destination:b,mode:"copy",root:b.root,name:"alpha"},
        {source:b,chat:y,projectHost:b,destination:a,mode:"copy",root:a.root,name:"beta"}];
    const record=r=>assert.ok(!JSON.stringify(r).includes("answer "));
    const options={ask:async()=>true,record,progress:console.log};
    const real=b.call;
    b.call=p=>p.op==="archive"?Promise.reject(Error("simulated")):real(p);
    await assert.rejects(transfer(jobs,options),/simulated/);
    b.call=real;
    for(const [e,t] of [[a,x],[b,y]]){
        assert.deepEqual((await e.rows()).map(r=>r.id),[t.id]);
        assert.equal(e.owner.binding.size,0);
    }
    console.log("OK · interrupted exchange restored both originals");
    for(const job of jobs)job.name+="2";
    const results=await transfer(jobs,options);
    for(const e of [a,b])await e.stop();
    const restarted=[];
    for(const [endpoint,job,result] of [[b,jobs[0],results[0]],[a,jobs[1],results[1]]]){
        const e=await launch(endpoint.name),rows=await e.rows();
        restarted.push(e);
        assert.deepEqual(rows.map(r=>r.id),[result.target]);
        const status=await e.call({op:"inspect",tx:result.tx,target:true});
        assert.deepEqual(status,{id:result.target,archived:false});
        const t=rows[0];
        assert.equal(t.title,job.chat.title);
        const history=await messages(e.owner.call.bind(e.owner),t);
        assert.equal(history.data.turns.length,15);
        assert.equal(history.data.turns.at(-1).lines.at(-1).text,"answer 14");
        assert.equal(fs.readFileSync(path.join(t.cwd,"example.txt"),"utf8"),job.source.name);
        assert.equal(fs.existsSync(path.join(t.cwd,".env")),false);
        assert.ok(fs.existsSync(path.join(job.chat.cwd,".env")));
    }
    console.log("OK · two-way exchange, 15 turns per chat, restart, exact history and files, no model calls");
    // Keep the current Codex server and bring a previously remote project home.
    const [source,projectHost]=restarted;
    const link={machine:projectHost.name,user:projectHost.user,cwd:path.join(projectHost.root,"alpha")};
    const anchor=require("../lib/remoteWorkspace").makeLink(source.projects,link);
    const data={id:randomUUID(),title:"Remote project",turns:[{id:randomUUID(),at:Date.now(),
        lines:[{role:"user",text:"project question"},{role:"assistant",text:"project answer"}]}]};
    const before=await importThread(source.owner.call.bind(source.owner),path.join(source.home,"input"),data,anchor,()=>{});
    const chat=(await source.rows()).find(t=>t.id===before.id);
    const [moved]=await transfer([{source,chat,projectHost,destination:source,mode:"project",root:source.root,name:"home"}],options);
    const after=(await source.rows()).find(t=>t.id===moved.target);
    assert.equal(after.project.machine,source.name);
    assert.equal(after.title,chat.title);
    assert.equal(fs.readFileSync(path.join(after.cwd,"example.txt"),"utf8"),"alpha");
    assert.ok(fs.existsSync(path.join(link.cwd,"example.txt")));
    assert.deepEqual(await source.call({op:"inspect",tx:moved.tx,id:chat.id,target:false}),{id:chat.id,archived:true});
    await source.checkExecutor();
    for(const e of restarted)await e.stop();
    console.log("OK · move project only, same Codex owner, former SSH project becomes local");
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
    for(const {child,closed} of children){if(child.exitCode===null)child.kill();await closed;}
    fs.rmSync(temp,{force:true,recursive:true,maxRetries:5});
});
