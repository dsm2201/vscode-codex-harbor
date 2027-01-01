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
    f.env.now+=31*day;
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
