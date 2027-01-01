"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path"),crypto=require("node:crypto");
const {storageFiles}=require("../lib/storageFiles"),{windowsStorage}=require("../lib/storageWindows");
const {storageAgent}=require("../lib/storageAgent");
const {level,alerts}=require("../lib/storage");
const windows=process.platform==="win32",day=86400000;
function temp(t,parent=os.tmpdir()){
    const root=fs.realpathSync.native(parent);
    const dir=fs.mkdtempSync(path.join(root,"harbor-storage-test-"));
    t.after(()=>{
        assert.equal(path.dirname(fs.realpathSync.native(dir)),root);
        assert.match(path.basename(dir),/^harbor-storage-test-[a-zA-Z0-9]+$/);
        fs.rmSync(dir,{recursive:true});
    });
    return dir;
}
function fixture(t,live=false){
    const home=temp(t),roaming=path.join(home,"roaming"),base=path.join(home,".codex");
    const active=path.join(base,"sessions"),archive=path.join(base,"archived_sessions");
    const packages=path.join(roaming,"Code","CachedExtensionVSIXs"),web=path.join(roaming,"Code","WebStorage");
    const target=temp(t,live?process.cwd():os.tmpdir());
    for(const dir of [active,archive,packages,web])fs.mkdirSync(dir,{recursive:true});
    const id=crypto.randomUUID(),file=path.join(archive,"rollout-2026-01-01T10-30-10-"+id+".jsonl");
    const log=path.join(active,"rollout-2026-01-03T10-30-10-"+crypto.randomUUID()+".jsonl");
    fs.writeFileSync(file,'{"role":"test","message":"private data"}\n'.repeat(32000));
    fs.writeFileSync(log,"active\n");
    fs.writeFileSync(path.join(base,"session_index.jsonl"),JSON.stringify({id,thread_name:"A <b>title</b>"}));
    const old=new Date(Date.now()-day*3);
    fs.utimesSync(file,old,old);
    const total=40*1024**3,free=22*1024**3;
    const platform={space:()=>({total,free}),idle:()=>true,
        volumes:()=>({sid:"test",drives:["C:","E:"].map(drive=>({drive,ntfs:true,cluster:4096,serial:drive,total,free}))}),
        protect(dir,create){if(create&&!fs.existsSync(dir))fs.mkdirSync(dir);return true;},
        allocation:rows=>rows.map(f=>({compressed:false,bytes:fs.statSync(f).size})),
        compress:()=>{throw Error("unexpected compression");}
    };
    if(live){
        const w=windowsStorage();
        Object.assign(platform,{protect:w.protect,allocation:w.allocation,compress:w.compress});
    }
    const env={home,roaming,sys:"C:",roots:{"C:":home,"E:":target},platform,now:Date.now()};
    const run=(op,args={})=>storageAgent({op,...args},windowsStorage,storageFiles,env);
    const scan=()=>run("scan");
    const act=(op,kind="settings",args={})=>run(op,{ticket:scan().tickets[kind],...args});
    return {env,home,base,active,archive,log,target,file,web,packages,run,scan,act,platform};
}
test("storage thresholds distinguish missing readings from low space",()=>{
    assert.deepEqual([0,9,10,14,15,20].map(v=>level(v,100)),[2,2,1,1,0,0]);
    assert.equal(level(0,0),0);
    assert.deepEqual(alerts([{error:"offline"},{id:"x",disks:[{drive:"C:",free:2,total:100}]}]).map(d=>d.level),[2]);
});
test("daily totals deduplicate hardlinks, never persist titles, and measure 7 and 30 days",t=>{
    const f=fixture(t);
    fs.linkSync(f.file,path.join(f.base,"copy"));
    const v=f.scan();
    assert.equal(v.top[0].title,"A <b>title</b>");
    assert.equal(v.eligible,0);assert.equal(v.week,null);assert.equal(v.month,null);
    assert.equal(v.total,v.groups.archive+v.groups.active+fs.statSync(path.join(f.base,"session_index.jsonl")).size);
    assert.doesNotMatch(JSON.stringify(v),/private data/);
    f.env.now+=7*day;fs.appendFileSync(f.log,"789");
    assert.equal(f.scan().week,3);
    f.env.now+=23*day;
    assert.equal(f.scan().month,3);
    assert.doesNotMatch(fs.readFileSync(path.join(f.home,".codex-harbor-storage/storage.json"),"utf8"),/title|private data/);
});
test("one scan per day, stale plan rejected, only approved old installer packages cleaned",t=>{
    const f=fixture(t);
    const installers=["demo.package-1.0.0-win32-x64","demo.same-1.0.0","demo.fake-1.0.0","other.tmp"];
    const bytes=Buffer.concat([Buffer.from("PK\u0003\u0004"),Buffer.alloc(64)]);
    for(const name of installers)fs.writeFileSync(path.join(f.packages,name),name.includes("fake")?Buffer.alloc(60):bytes);
    fs.linkSync(path.join(f.packages,installers[1]),path.join(f.web,"linked"));
    fs.writeFileSync(path.join(f.web,installers[0]),bytes);
    const stale=f.scan();assert.equal(stale.cleanable,0);
    f.env.now+=6*day;
    assert.equal(f.scan().cleanable,0);
    f.env.now+=2*day;
    assert.equal(f.run("clean",{ticket:stale.tickets.clean}).error,"changed");
    assert.equal(f.run("monitor").disks.length,1);assert.equal(f.scan().cleanable,bytes.length);
    assert.equal(f.act("auto","settings",{on:true}).auto,true);
    f.env.now+=day;f.run("monitor");assert.equal(f.scan().lastClean.bytes,bytes.length);
    assert.deepEqual(fs.readdirSync(f.packages).sort(),installers.slice(1).sort());
    assert.ok(fs.existsSync(path.join(f.web,installers[0]))&&fs.existsSync(f.log)&&fs.existsSync(f.file));
});
test("folder, target, lock, user approval and offline writer guards fail closed",t=>{
    const f=fixture(t);
    assert.equal(f.act("target","settings",{drive:"C:\\escape"}).error,"volume");
    f.platform.idle=()=>false;
    assert.equal(f.act("move","move").error,"busy");
    f.platform.idle=()=>true;f.platform.protect=()=>false;
    assert.equal(f.act("move","move").error,"acl");
    f.platform.space=()=>({free:1,total:100});
    assert.equal(f.act("move","move").error,"space");
    fs.writeFileSync(path.join(f.home,".codex-harbor-storage/operation.lock"),String(process.pid));
    assert.equal(f.scan().error,"locked");
    assert.ok(!fs.lstatSync(f.active).isSymbolicLink());
});
test("backup mismatch and linked archive cannot touch original data",t=>{
    const f=fixture(t);
    fs.linkSync(f.file,path.join(f.target,"other"));
    assert.equal(f.act("compress","compress").error,"changed");
    assert.equal(f.act("move","move").error,"unsafe");
    assert.ok(fs.existsSync(f.log));
});
test("switch failure restores both original directories, including a profile junction",{skip:!windows},t=>{
    const f=fixture(t);
    const profile=path.join(f.home,"profile");
    fs.symlinkSync(f.active,profile,"junction");
    let checks=0;f.platform.idle=()=>++checks<3;
    assert.equal(f.act("move","move").error,"busy");
    assert.equal(f.scan().phase,"");
    assert.equal(fs.readFileSync(path.join(profile,path.basename(f.log)),"utf8"),"active\n");
    for(const dir of [f.active,f.archive])assert.equal(fs.lstatSync(dir).isSymbolicLink(),false);
});
test("NTFS history switch and rollback retain appended turns and support archive / restore",{skip:!windows},t=>{
    const f=fixture(t,true),profile=path.join(f.home,"profile");
    fs.symlinkSync(f.active,profile,"junction");
    const v=f.act("move","move");
    assert.equal(v.phase,"mounted");assert.equal(v.source,"E:");
    const remote=fs.realpathSync.native(f.active);
    assert.ok(remote.startsWith(f.target+path.sep));
    fs.appendFileSync(path.join(profile,path.basename(f.log)),"next\n");
    const archived=path.join(f.archive,path.basename(f.log));
    fs.renameSync(f.log,archived);fs.renameSync(archived,f.log);
    assert.equal(f.act("finalize").released,true);
    assert.equal(f.act("rollback").phase,"");
    assert.equal(fs.lstatSync(f.active).isSymbolicLink(),false);
    assert.equal(fs.readFileSync(f.log,"utf8"),"active\nnext\n");
    assert.ok(fs.existsSync(f.file)&&fs.existsSync(remote));
});
test("remote viewers never permit switching or touching live data, only a verified and unlocked detached original",{skip:!windows},t=>{
    const f=fixture(t,true);
    assert.equal(f.act("move","move").phase,"mounted");
    const dir=path.dirname(path.dirname(fs.realpathSync.native(f.active)));
    const parked=path.join(f.base,fs.readdirSync(f.base).find(n=>n.startsWith(".harbor-original-")));
    const old=path.join(parked,"sessions",path.basename(f.log));
    const saved=path.join(dir,"backup","sessions",path.basename(f.log));
    fs.appendFileSync(f.log,"new message\n");
    f.platform.idle=()=>false;
    const w={count:8,clients:3,editor:true,tray:false};
    f.platform.writers=()=>w;
    assert.equal(f.act("finalize").error,"busy");
    w.editor=false;
    assert.equal(f.act("rollback").error,"busy");
    const allocation=f.platform.allocation;
    f.platform.allocation=files=>files.map(()=>({unsafe:true}));
    assert.equal(f.act("finalize").error,"busy");
    assert.ok(fs.existsSync(old));
    f.platform.allocation=allocation;
    fs.writeFileSync(path.join(parked,"unexpected"),"keep");
    assert.equal(f.act("finalize").error,"changed");
    fs.unlinkSync(path.join(parked,"unexpected"));
    assert.equal(f.act("finalize").released,true);
    assert.ok(!fs.existsSync(parked));
    assert.equal(fs.readFileSync(f.log,"utf8"),"active\nnew message\n");
    assert.equal(fs.readFileSync(saved,"utf8"),"active\n");
    assert.equal(f.act("finalize").error,"state");
});
test("a new message after an interrupted switch cannot be hidden by recovery",{skip:!windows},t=>{
    const f=fixture(t);
    assert.equal(f.act("move","move").phase,"mounted");
    const store=path.join(f.home,".codex-harbor-storage/storage.json"),data=JSON.parse(fs.readFileSync(store));
    data.move.phase="switching";fs.writeFileSync(store,JSON.stringify(data));
    fs.appendFileSync(f.log,"after switch\n");
    assert.equal(f.act("rollback").error,"changed");
    assert.equal(fs.readFileSync(f.log,"utf8"),"active\nafter switch\n");
});
test("low storage service worker notifications never open a foreign thread or display arbitrary data",async()=>{
    const vm=require("node:vm"),events={},display=[];
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../desk/public/sw.js"),"utf8"),{self:{
        addEventListener:(name,fn)=>events[name]=fn,registration:{showNotification:(title,data)=>display.push(data)}
    }});
    for(const kind of ["storageLow","storageCritical","storageInvalid"]){
        events.push({data:{json:()=>({kind,body:"private",name:"private",threadId:"private",slot:1,event:"a".repeat(32)})},waitUntil:()=>{}});
    }
    assert.equal(display.length,2);
    assert.match(display[0].body,/15%/);assert.match(display[1].body,/10%/);
    assert.doesNotMatch(JSON.stringify(display),/private/);
    assert.equal(display[0].data.slot,null);assert.equal(display[1].data.ref,null);
});
test("interrupted journal supports explicit recovery, foreign junctions rejected",{skip:!windows},t=>{
    const f=fixture(t);
    assert.equal(f.act("move","move").phase,"mounted");
    const store=path.join(f.home,".codex-harbor-storage/storage.json"),data=JSON.parse(fs.readFileSync(store));
    data.move.phase="switching";fs.writeFileSync(store,JSON.stringify(data));
    assert.equal(f.scan().unavailable,"interrupted");
    assert.equal(f.act("rollback").phase,"");
    fs.symlinkSync(f.target,path.join(f.active,"foreign"),"junction");
    assert.equal(f.act("move","move").error,"unsafe");
});
test("real compact and protected backup work on a disposable NTFS archive",{skip:!windows},t=>{
    const f=fixture(t,true);
    const w=windowsStorage(),d=w.volumes().drives.find(x=>x.drive===path.parse(f.file).root.slice(0,2));
    if(!d?.ntfs||d.cluster>4096)return t.skip("requires NTFS compression");
    const before=fs.readFileSync(f.file);
    const v=f.act("compress","compress");
    assert.equal(v.error,undefined);
    assert.equal(v.result.verified,true);assert.ok(v.result.delta>0);
    const privateDir=path.join(f.target,fs.readdirSync(f.target)[0]);
    assert.equal(w.protect(privateDir,false),true);
    const backup=path.join(privateDir,"archives",crypto.createHash("sha256").update(before).digest("hex")+".jsonl");
    assert.ok(fs.readFileSync(backup).equals(before));
    assert.equal(f.act("expand","compress").reversible,0);
    assert.ok(fs.readFileSync(f.file).equals(before));
});
test("shared Codex profile sees both paths, the same chat and token meter after a switch",{skip:!windows},async t=>{
    const f=fixture(t),{prepareSharedHome}=require("../profiles/bin/shared-home"),{readUsage}=require("../lib/sessionUsage");
    const profile=path.join(f.home,"account");
    const id=crypto.randomUUID(),rel=path.join("2026","12","01","rollout-2026-12-01T10-30-10-"+id+".jsonl");
    const logical=path.join(f.active,rel),fromProfile=path.join(profile,"sessions",rel);
    fs.mkdirSync(path.dirname(logical),{recursive:true});
    const event=(type,payload)=>JSON.stringify({timestamp:"2026-12-01",type,payload})+"\n";
    fs.writeFileSync(logical,event("session_meta",{id})+event("event_msg",{type:"token_count",info:{
        model_context_window:1000,last_token_usage:{total_tokens:125}
    }}));
    prepareSharedHome(profile,f.base);
    assert.equal(f.scan().top[0].title,"A <b>title</b>");
    assert.equal(f.act("move","move").phase,"mounted");
    prepareSharedHome(profile,f.base);
    for(const [file,home] of [[fromProfile,profile],[logical,f.base],[fs.realpathSync.native(fromProfile),profile]]){
        const usage=await readUsage(file,id,home);
        assert.equal(usage?.contextPercent,12,path.relative(f.home,file));
    }
    assert.equal(f.act("rollback").phase,"");
    assert.equal((await readUsage(fromProfile,id,profile)).contextPercent,12);
});
test("corrupt backup prevents removal of all parked copies",{skip:!windows},t=>{
    const f=fixture(t);
    assert.equal(f.act("move","move").phase,"mounted");
    const dir=path.dirname(path.dirname(fs.realpathSync.native(f.active)));
    fs.appendFileSync(path.join(dir,"backup","sessions",path.basename(f.log)),"changed");
    assert.equal(f.act("finalize").error,"verify");
    assert.equal(f.act("rollback").phase,"");
    assert.equal(fs.readFileSync(f.log,"utf8"),"active\n");
});
test("storage alerts never transmit host names or chat details, honor revocation and allow escalation",async()=>{
    const {MobilePush}=require("../lib/mobilePush");
    let data=JSON.stringify({sub:{},links:[{host:"abc",threadId:"private"}]}),allowed=true;
    const mobile=new MobilePush({get:()=>data,store:(_,v)=>data=v},()=>allowed);
    const sent=[];
    mobile.deliver=async(id,state,value)=>{sent.push(value);return true;};
    await Promise.all([mobile.storage("a",1),mobile.storage("a",1)]);
    await mobile.storage("a",2);await mobile.storage("a",1);await mobile.storage("a",0);
    await mobile.storage("a",1);allowed=false;await mobile.storage("a",2);
    assert.deepEqual(sent,[{kind:"storageLow"},{kind:"storageCritical"},{kind:"storageLow"}]);
    assert.equal(JSON.parse(data).links[0].threadId,"private");
});
test("storage actions require a plan, confirmation and the same configured remote",async()=>{
    const {createStoragePanel,plan}=require("../lib/storagePanel");
    const messages=[],calls=[],panel={webview:{postMessage:m=>messages.push(m)}};
    const v={target:"E:",system:"C:",tickets:{compress:"trusted",move:"ok"},eligible:28,groups:{archive:28,active:5}};
    const s={name:"Studio",id:"x",storage:async q=>{calls.push(q);return v;}};
    let specs=[s],approve=async()=>undefined;
    const ctx={globalStorageUri:{fsPath:"test-only"},globalState:{get:()=>({})}};
    const c=createStoragePanel({workspace:{isTrusted:true},window:{showWarningMessage:(...args)=>approve(...args)}},ctx,()=>panel,()=>{},()=>specs);
    try{
        const action={id:"x",op:"compress",drive:"C:",ticket:"forged",file:"ignore"};
        assert.equal(plan(v,{op:"move"},true),undefined);
        await c.handle(action);assert.equal(calls.length,0);
        await c.handle({op:"scan"});assert.equal(messages.at(-1).view.tickets,undefined);
        await c.handle(action);assert.equal(calls.length,1);
        approve=async(_,opt,b)=>{assert.equal(opt.modal,true);return b;};
        await c.handle(action);assert.deepEqual(calls.at(-1),{op:"compress",ticket:"trusted"});
        approve=async(_,opt,b)=>{specs=[];return b;};
        await c.handle(action);assert.equal(calls.length,2);
    }finally{c.dispose();}
});

const GiB=1024**3;
const journal=f=>path.join(f.home,".codex-harbor-storage/storage.json");
function setSpace(f,free=23,total=112){
    f.platform.space=()=>({total:total*GiB,free:free*GiB});
    const old=f.platform.volumes;
    f.platform.volumes=()=>({sid:"test",drives:old().drives.map(d=>({...d,...f.platform.space()}))});
}
function seed(dir,name,size=4096){
    const file=path.join(dir,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,Buffer.alloc(size));
    return file;
}
function addPackage(f,name="example.package-1.0.0-win32-x64"){
    const file=path.join(f.packages,name);
    fs.writeFileSync(file,Buffer.concat([Buffer.from("PK\u0003\u0004"),Buffer.alloc(64)]));
    return file;
}
test("reserve is per PC, goal-only alert precedes percent warnings and accepts zero",t=>{
    const f=fixture(t);
    assert.equal(f.scan().goal,0);
    setSpace(f);
    const v=f.scan();assert.equal(v.goal,50*GiB);
    assert.equal(alerts([f.run("monitor")])[0].level,0.5);
    assert.deepEqual([.2,.12,.07].map(p=>level(p*100,100,50)),[0.5,1,2]);
    assert.equal(level(50,100,50),0);assert.equal(level(60,100,200),0);
    for(const gib of [-1,113,2.5,"20",null])assert.equal(f.run("goal",{gib,ticket:v.tickets.settings}).error,"state");
    assert.equal(f.run("goal",{gib:25,ticket:v.tickets.settings}).goal,25*GiB);
    assert.equal(f.run("goal",{gib:20,ticket:v.tickets.settings}).error,"changed");
    assert.equal(f.act("goal","settings",{gib:0}).goal,0);
    assert.deepEqual(alerts([f.run("monitor")]),[]);
    assert.equal(f.scan().goal,0);
});
test("plugin staging and WebStorage stay separate from removable installers and totals are not duplicated",t=>{
    const f=fixture(t),before=f.scan();
    const staged=seed(f.base,"plugins/.remote-plugin-install-staging/one/package.bin");
    const web=seed(f.env.roaming,"Code/WebStorage/cache/live.bin");
    const v=f.scan();
    assert.equal(v.groups.staging,4096);assert.equal(v.groups.web,4096);
    assert.equal(v.groups.codex,before.groups.codex);assert.equal(v.total,before.total+8192);
    f.act("auto","settings",{on:true});f.env.now+=9*day;f.run("monitor");
    assert.ok(fs.existsSync(staged)&&fs.existsSync(web));
    assert.deepEqual(f.scan().changes.staging,[null,null,null]);
});
test("daily metadata samples measure app folders, separate actual caches and never persist names",t=>{
    const f=fixture(t),local=f.env.local=path.join(f.home,"local");
    const apps=path.join(f.home,"Apps");f.env.programs=[apps];
    const chrome=seed(local,"Google/Chrome/User Data/Profile 3/Cache/Cache_Data/data");
    seed(local,"Google/Chrome/User Data/Profile 3/Network/Cookies");
    seed(local,"Google/Chrome/User Data/Profile 3/Service Worker/CacheStorage/data");
    seed(local,"pip/cache/http-v2/abc");seed(local,"pip/important.cfg");
    seed(local,"npm-cache/_cacache/data");seed(local,"npm-cache/_npx/package/exe");
    seed(f.env.roaming,"npm/node_modules/@openai/codex.exe");
    seed(local,"Programs/App Suite/program.exe");
    seed(f.home,"Downloads/personal photos/file.jpg");
    seed(apps,"My Tool/Program.exe");seed(apps,"Work/PROJECT_CONTEXT.md");
    const file=seed(apps,"Work/database.db");
    const by=(v,label)=>v.survey.rows.find(r=>r.label===label);
    const a=f.scan();
    assert.equal(by(a,"My Tool").kind,"app");assert.equal(by(a,"Work").kind,"protected");
    assert.equal(by(a,"npm").kind,"protected");assert.equal(by(a,"npm").cache,0);
    assert.equal(by(a,"npm-cache").cache,4096);assert.equal(by(a,"pip").cache,4096);
    assert.equal(by(a,"Google").cache,4096);assert.equal(by(a,"Google").size,3*4096);
    assert.equal(by(a,"Downloads").kind,"personal");
    assert.equal(by(a,"App Suite").scope,"userApps");
    assert.equal(by(a,"Programs"),undefined);
    assert.equal(by(a,"Code"),undefined);
    assert.deepEqual(by(a,"Google").growth,[null,null,null]);
    assert.doesNotMatch(JSON.stringify(a.survey),/personal photos|file\.jpg|database\.db|Cookies|\.exe|User Data|private data/);
    fs.appendFileSync(chrome,"extra");
    f.run("monitor");
    assert.equal(by(f.scan(),"Google").cache,4096);
    assert.equal(by(f.run("survey"),"Google").cache,4101);
    f.env.now+=day;fs.appendFileSync(chrome,"1234");fs.appendFileSync(f.log,"1");
    assert.equal(f.run("monitor").disks.length,1);
    const b=f.scan();
    assert.deepEqual(by(b,"Google").growth,[4,null,null]);
    assert.equal(b.daily,1);assert.deepEqual(b.changes.active,[1,null,null]);
    f.env.now+=6*day;fs.truncateSync(chrome,4095);
    assert.deepEqual(by(f.scan(),"Google").growth,[null,-6,null]);
    f.env.now+=23*day;
    assert.deepEqual(by(f.scan(),"Google").growth,[null,null,-6]);
    assert.doesNotMatch(fs.readFileSync(journal(f),"utf8"),/My Tool|Google|Chrome|database|file.jpg|@openai|App Suite|personal photos|User Data/);
    assert.equal(f.run("clean",{ticket:f.scan().tickets.clean,path:file}).error,"changed");
    assert.equal(fs.statSync(file).size,4096);
    f.env.now+=33*day;f.run("monitor");
    assert.equal(JSON.parse(fs.readFileSync(journal(f))).survey.length,1);
});
test("survey stops at its budget, excludes incomplete samples and never follows cross-folder links",t=>{
    const f=fixture(t),local=f.env.local=path.join(f.home,"local");
    const a=seed(local,"pip/cache/wheels/cache");
    fs.linkSync(a,path.join(local,"pip/cache/wheels/other"));
    if(windows)fs.symlinkSync(f.archive,path.join(local,"pip/cache/wheels/redirect"),"junction");
    f.env.surveyLimit=2;
    const v=f.scan();assert.equal(v.survey.partial,true);assert.equal(v.survey.rows[0].incomplete,true);
    f.env.now+=day;delete f.env.surveyLimit;
    const row=f.scan().survey.rows[0];
    assert.equal(row.size,4096);assert.equal(row.cache,0);assert.deepEqual(row.growth,[null,null,null]);
});
test("old aggregate samples survive upgrade and the serialized SSH worker includes the survey",t=>{
    const f=fixture(t),d=Math.floor(f.env.now/day);
    f.scan();
    fs.writeFileSync(journal(f),JSON.stringify({days:[{date:d-1,total:42}],sampled:d,compressed:{},other:{value:1}}));
    f.run("monitor");
    const j=JSON.parse(fs.readFileSync(journal(f),"utf8"));
    assert.equal(j.other.value,1);assert.equal(j.survey.length,1);
    const a=f.scan();assert.equal(a.daily,a.total-42);assert.equal(a.changes.archive[0],null);
    const {program}=require("../lib/storage"),vm=require("node:vm");
    const script=program({op:"scan"}).replace('windowsStorage,storageFiles)));','windowsStorage,storageFiles,fixtureEnv)));');
    let view;
    assert.ok(script.includes("storageFiles,fixtureEnv"));
    vm.runInNewContext(script,{process:{env:{}},require,Buffer,fixtureEnv:f.env,console:{log:s=>{view=JSON.parse(s);}}});
    assert.ok(view.survey);assert.equal(view.total,a.total);
});
test("cache move is an independent transaction and retains new installers on return",{skip:!windows},t=>{
    const f=fixture(t),file=addPackage(f);
    const original=fs.readFileSync(file),target=seed(f.home,".vscode/extensions/demo/extension.js");
    const profile=seed(f.env.roaming,"Code/User/globalStorage/secret.data");
    const v=f.act("move","move");assert.equal(v.phase,"mounted");
    const live=fs.realpathSync.native(f.active);
    const a=f.act("movePackages","installers",{path:f.web});
    assert.equal(a.installerMove.phase,"mounted");assert.equal(a.installerMove.source,"E:");
    assert.equal(a.phase,"mounted");assert.equal(a.installerMove.parked,original.length);
    assert.equal(fs.lstatSync(f.packages).isSymbolicLink(),true);
    assert.ok(fs.readFileSync(file).equals(original));
    assert.equal(a.groups.packages,original.length);
    assert.equal(f.run("monitor").disks.length,2);
    const newer=addPackage(f,"sample.update-23.1.1");
    assert.equal(f.act("finalizePackages").installerMove.released,true);
    assert.ok(fs.existsSync(newer));assert.ok(fs.existsSync(file));
    const b=f.act("rollbackPackages");
    assert.equal(b.installerMove.phase,"");assert.equal(b.phase,"mounted");
    assert.equal(fs.lstatSync(f.packages).isSymbolicLink(),false);
    assert.equal(fs.realpathSync.native(f.active),live);
    assert.ok(fs.existsSync(newer));assert.ok(fs.existsSync(profile));assert.ok(fs.existsSync(target));
    assert.equal(f.act("rollback").phase,"");
});
test("cache approval expires on a changed file list, blocked writers and foreign files cannot move",t=>{
    const f=fixture(t);addPackage(f);
    const a=f.scan();assert.ok(a.installerMove.movable);
    seed(f.packages,"AGENTS.md");
    assert.equal(f.run("movePackages",{ticket:a.tickets.installers}).error,"changed");
    assert.equal(f.act("movePackages","installers").error,"unsafe");
    assert.equal(fs.lstatSync(f.packages).isSymbolicLink(),false);
    const b=fixture(t);addPackage(b);b.platform.idle=()=>false;
    assert.equal(b.act("movePackages","installers").error,"busy");
});
test("tampered installer backup blocks release and a lost mount does not mask chat status",{skip:!windows},t=>{
    const f=fixture(t),file=addPackage(f);
    const a=f.act("movePackages","installers");assert.equal(a.installerMove.phase,"mounted");
    const live=fs.realpathSync.native(f.packages);
    const backup=path.join(live,"../../backup","CachedExtensionVSIXs",path.basename(file));
    fs.appendFileSync(backup,"tamper");
    assert.equal(f.act("finalizePackages").error,"verify");
    fs.unlinkSync(f.packages);
    fs.symlinkSync(f.archive,f.packages,"junction");
    const broken=f.scan();
    assert.ok(broken.packageIssue);assert.equal(broken.unavailable,"");
    assert.equal(broken.cleanable,0);assert.equal(broken.installerMove.released,false);
    assert.equal(f.act("rollbackPackages").error,"unsafe");
    assert.ok(fs.existsSync(f.file));
});
test("remote app controls cannot open the local Settings app or pass an untrusted address",async t=>{
    const {createStoragePanel,plan}=require("../lib/storagePanel");
    const sent=[],uris=[],calls=[];
    const panel={webview:{postMessage:m=>sent.push(m)}};
    const specs=[false,true].map(local=>({local,id:String(local),name:"Test",storage:async q=>{
        calls.push(q);return {system:"C:",tickets:{settings:"ok"},drives:[{drive:"C:",total:100*GiB}]};
    }}));
    const fake={workspace:{isTrusted:true},window:{},env:{openExternal:u=>uris.push(u)},Uri:{parse:x=>x}};
    const ctx={globalStorageUri:{fsPath:"test-only"}};
    const c=createStoragePanel(fake,ctx,()=>panel,()=>{},()=>specs);
    t.after(()=>c.dispose());
    await c.handle({op:"scan"});
    await c.handle({id:"false",op:"apps",url:"arbitrary"});
    assert.deepEqual(uris,[]);
    await c.handle({id:"true",op:"apps",url:"arbitrary"});
    assert.deepEqual(uris,windows?["ms-settings:appsfeatures"]:[]);
    await c.handle({id:"false",op:"goal",gib:50,ticket:"fake",path:"other"});
    assert.deepEqual(calls.at(-1),{op:"goal",gib:50,ticket:"ok"});
    assert.equal(plan({tickets:{},installerMove:{movable:true},target:"E:"},{op:"movePackages"},true),undefined);
});

test("real worker reads only fixture names and stabilizes storage settings in a disposable Windows profile",{skip:!windows},t=>{
    const f=fixture(t),local=path.join(f.home,"local"),apps=path.join(f.home,"programs");
    seed(local,"pip/cache/http-v2/a");seed(apps,"Test Editor/asset");
    const {program}=require("../lib/storage"),{execFileSync}=require("node:child_process");
    const env={SystemRoot:process.env.SystemRoot,TEMP:os.tmpdir(),TMP:os.tmpdir(),PATH:process.env.PATH,
        USERPROFILE:f.home,APPDATA:f.env.roaming,LOCALAPPDATA:local,ProgramW6432:apps,ProgramFiles:apps,"ProgramFiles(x86)":apps};
    const output=execFileSync(process.execPath,["-"],{input:program({op:"scan"}),env,cwd:f.home,timeout:60000,windowsHide:true});
    const v=JSON.parse(output);
    assert.ok(output.length<65536);
    assert.equal(v.error,undefined);
    assert.ok(v.drives.some(d=>d.drive===v.system&&d.free>0));
    assert.deepEqual(v.survey.rows.map(r=>r.label).sort(),["Test Editor","pip"]);
    assert.ok(fs.existsSync(journal(f)));
});
test("growth uses actual free space and does not invent data on missed days",t=>{
    const f=fixture(t);setSpace(f,23);
    assert.deepEqual(f.scan().spaceChanges,[null,null,null]);
    f.env.now+=day;setSpace(f,21);
    assert.deepEqual(f.scan().spaceChanges,[-2*GiB,null,null]);
    f.env.now+=6*day;setSpace(f,24);
    assert.deepEqual(f.scan().spaceChanges,[null,GiB,null]);
});
test("a new file after consent prevents switching the installer directory",t=>{
    const f=fixture(t);addPackage(f);
    f.platform.idle=()=>{seed(f.packages,"foreign.sqlite");return true;};
    assert.equal(f.act("movePackages","installers").error,"changed");
    assert.equal(fs.lstatSync(f.packages).isSymbolicLink(),false);
    assert.ok(fs.existsSync(path.join(f.packages,"foreign.sqlite")));
});
test("interrupted installer switch recovers independently of chats and survives a busy client",{skip:!windows},t=>{
    const f=fixture(t),file=addPackage(f);
    let count=0;
    f.platform.idle=()=>++count<3;
    assert.equal(f.act("movePackages","installers").error,"busy");
    assert.equal(fs.lstatSync(f.packages).isSymbolicLink(),false);
    f.platform.idle=()=>true;
    assert.equal(f.act("movePackages","installers").installerMove.phase,"mounted");
    const data=JSON.parse(fs.readFileSync(journal(f)));
    data.packageMove.phase="switching";fs.writeFileSync(journal(f),JSON.stringify(data));
    assert.equal(f.scan().packageIssue,"interrupted");
    assert.equal(f.act("rollbackPackages").installerMove.phase,"");
    assert.equal(fs.lstatSync(f.packages).isSymbolicLink(),false);
    assert.ok(fs.existsSync(file)&&fs.existsSync(f.log));
});
test("only fixed target alerts reach a test phone, with daily suppression, escalation and reset",async()=>{
    const {MobilePush}=require("../lib/mobilePush"),vm=require("node:vm");
    const callbacks={},messages=[];
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../desk/public/sw.js"),"utf8"),{self:{
        addEventListener:(n,fn)=>callbacks[n]=fn,registration:{showNotification:(title,data)=>messages.push(data)}
    }});
    let data=JSON.stringify({sub:{},links:[{host:"sensitive",threadId:"private"}]});
    const mobile=new MobilePush({get:()=>data,store:(_,v)=>{data=v;}},()=>true);
    mobile.deliver=async(id,state,value)=>{
        callbacks.push({data:{json:()=>value},waitUntil:()=>{}});return true;
    };
    for(const free of [23,23,14,9,10,80,30]){
        const rows=[{id:"sensitive",name:"private",disks:[{drive:"C:",total:100,free,goal:50}]}];
        const max=Math.max(0,...alerts(rows).map(a=>a.level));
        await mobile.storage("test",max);
    }
    assert.equal(messages.length,4);assert.match(messages[0].body,/запаса/);
    assert.match(messages[1].body,/15%/);assert.match(messages[2].body,/10%/);
    assert.equal(messages[0].body,messages[3].body);
    assert.doesNotMatch(JSON.stringify(messages),/sensitive|private|50|C:/);
});

test("overlapping panels wait for the sample and never duplicate a confirmed package move",async t=>{
    const {createStoragePanel}=require("../lib/storagePanel");
    const panel={webview:{postMessage(){}}},calls=[];
    const v={groups:{packages:123},installerMove:{movable:true},tickets:{installers:"verified"},target:"E:"};
    let locked=true,confirm;
    const s={id:"peer",name:"Remote",storage:async q=>{
        calls.push(q);
        if(locked){locked=false;return {error:"locked"};}
        return q.op==="scan"?v:{error:"unknown"};
    }};
    const fake={workspace:{isTrusted:true},window:{showWarningMessage:(_,options,label)=>{
        assert.ok(options.modal);
        return new Promise(resolve=>{confirm=()=>resolve(label);});
    }}};
    const c=createStoragePanel(fake,{globalStorageUri:{fsPath:"test-only"}},()=>panel,()=>{},()=>[s]);
    t.after(()=>c.dispose());
    await c.handle({op:"scan"});
    assert.deepEqual(calls.map(x=>x.op),["scan","scan"]);
    const action={id:"peer",op:"movePackages",file:"ignore",drive:"other"};
    const run=c.handle(action);
    await c.handle(action);
    confirm();await run;
    await c.handle(action);
    assert.deepEqual(calls.slice(2),[{op:"movePackages",ticket:"verified"}]);
});
