"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{spawn}=require("node:child_process");
const {createInterface}=require("node:readline");
const {once}=require("node:events");
const {location}=require("../lib/deskHost");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test("detached desktop process handles a lost pipe, restores approval and finishes without a duplicate",
 {skip:process.platform!=="win32",timeout:18000},async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-disconnect-"));
    const env={...process.env,HANDOFF_SESSION:"51",LOCALAPPDATA:dir,HANDOFF_PROFILE_HOME:"",HANDOFF_CODEX:process.execPath};
    fs.copyFileSync(require.resolve("../profiles/bin/rpc-lines"),path.join(dir,"rpcLines.js"));
    for(const f of ["moveHost.js","moveFiles.js","moveHistory.js","remoteWorkspace.js","transport.js","skillRoutes.js","chatProjects.js","compaction.js","threadHistory.js","sessionUsage.js","continuity.js","model.js","ownerUpgrade.js","exchange.js","outcomes.js","deskFeed.js","deskRuntime.js","deskActivity.js"])fs.copyFileSync(path.resolve(__dirname,"../lib",f),path.join(dir,f));
    fs.writeFileSync(path.join(dir,"codexInstall.js"),[
        'const test={exe:process.execPath,identity:"fixture",version:"0.0.1",missing:[]};',
        'exports.inspect=exports.resolveCodex=()=>test; exports.cliVersion=async()=>"0.0.1";'
    ].join("\n"));
    const proxy=path.join(dir,"deskHost.js"),engine=path.join(dir,"fake.js");
    const file=location(env);
    const count=path.join(dir,"count");
    // Run production owner/pipe/dispatch code against a local deterministic
    // app-server substitute. No live conversations or account store are used.
    fs.writeFileSync(proxy,fs.readFileSync(require.resolve("../lib/deskHost"),"utf8")
        .replace('const args=["app-server"];',"const args=["+JSON.stringify(engine)+"];")
        .replace("last<90000","last<1000").replace("},3000);","},200);"));
    fs.writeFileSync(engine,[
        'const send=m=>console.log(JSON.stringify(m));',
        'require("readline").createInterface({input:process.stdin}).on("line",line=>{',
        'const m=JSON.parse(line);',
        'if(m.method==="initialize")send({id:m.id,result:{ok:true}});',
        'if(m.method==="thread/items/list")send({id:m.id,result:{data:[{type:"commandExecution",aggregatedOutput:m.params.cursor+"\\u2028next\\u2029end"}]}});',
        'if(m.method==="turn/start"){require("fs").appendFileSync('+JSON.stringify(count)+',"x");',
        'send({id:m.id,result:{turn:{id:"t1",status:"inProgress"}}});',
        'setTimeout(()=>send({method:"item/fileChange/requestApproval",params:{threadId:"chat",turnId:"t1"},id:8}),150);}',
        'if(m.id===8&&m.result)send({method:"turn/completed",params:{threadId:"chat",turn:{id:"t1",status:"completed"}}});',
        '});'
    ].join("\n"));
    const clients=[];
    t.after(async()=>{
        for(const c of clients)if(c.exitCode===null&&c.signalCode===null)c.kill();
        if(fs.existsSync(file))return;
        fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});
    });
    async function client(){
        const c=spawn(process.execPath,[proxy],{cwd:dir,env,windowsHide:true});
        clients.push(c);
        const iter=createInterface({input:c.stdout})[Symbol.asyncIterator]();
        const read=async()=>JSON.parse((await iter.next()).value);
        const send=m=>c.stdin.write(JSON.stringify(m)+"\n");
        send({method:"initialize",params:{},id:11});
        assert.ok((await read()).result.ok);send({method:"initialized"});
        return {send,read,c};
    }
    const a=await client();
    const id=JSON.parse(fs.readFileSync(file)).pid;
    a.send({id:2,method:"thread/items/list",params:{threadId:"chat",cursor:"строка\u2028ещё"}});
    assert.equal((await a.read()).result.data[0].aggregatedOutput,"строка\u2028ещё\u2028next\u2029end");
    a.send({id:3,method:"turn/start",params:{threadId:"chat",clientUserMessageId:"unique"}});
    assert.equal((await a.read()).result.turn.id,"t1");
    const exited=once(a.c,"exit");a.c.kill();await exited;
    await sleep(1750); // exceeds idle TTL, job still running
    const b=await client();
    assert.equal(JSON.parse(fs.readFileSync(file)).pid,id);
    b.send({id:4,method:"handoff/attach",params:{threadId:"chat"}});
    assert.equal((await b.read()).result.active,"t1");
    assert.equal((await b.read()).id,8);
    b.send({id:8,result:{decision:"decline"}});
    assert.equal((await b.read()).method,"turn/completed");
    assert.equal(fs.readFileSync(count,"utf8"),"x");
    b.c.stdin.end();await once(b.c,"exit");
    for(let i=0;i<35&&fs.existsSync(file);i++)await sleep(100);
    assert.ok(!fs.existsSync(file),"idle owner must release its private pipe");
});

test("Windows pipes: two clients survive a background binary replacement and keep one owner",
 {skip:process.platform!=="win32",timeout:18000},async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-swap-"));
    const trace=path.join(dir,"trace"),proxy=path.join(dir,"deskHost.js"),engine=path.join(dir,"fake.js");
    const install=version=>{
        const relativeLocation="openai.chatgpt-"+version+"-win32-x64";
        const bin=path.join(dir,relativeLocation,"bin","windows-x86_64");
        fs.mkdirSync(bin,{recursive:true});
        for(const name of ["codex.exe","codex-code-mode-host.exe","codex-command-runner.exe","codex-windows-sandbox-setup.exe","rg.exe"])
            fs.writeFileSync(path.join(bin,name),"fixture");
        fs.writeFileSync(path.join(dir,"extensions.json"),JSON.stringify([{relativeLocation,version,identifier:{id:"openai.chatgpt"}}]));
        return bin;
    };
    const first=install("31.1.1");
    const env={...process.env,HANDOFF_SESSION:"61",LOCALAPPDATA:dir,HANDOFF_PROFILE_HOME:"",HANDOFF_CODEX:path.join(first,"codex.exe")};
    fs.copyFileSync(require.resolve("../profiles/bin/rpc-lines"),path.join(dir,"rpcLines.js"));
    const file=location(env);
    for(const f of ["moveHost","moveFiles","moveHistory","remoteWorkspace","transport","model","skillRoutes","chatProjects","compaction","threadHistory","sessionUsage","continuity","deskActivity","codexInstall","ownerUpgrade","deskRuntime","exchange","outcomes","deskFeed","deskHost"]){
        let src=fs.readFileSync(require.resolve("../lib/"+f),"utf8");
        if(f==="deskRuntime"){
            src=src.replace("spawn(install.exe,args,","spawn(process.execPath,["+JSON.stringify(engine)+",install.version],")
                .replace("version=cliVersion","version=async()=>\"0.0.1\"");
            assert.ok(src.includes("spawn(process.execPath,"));
        }
        if(f==="deskHost")src=src.replace("last<90000","last<600").replace("},3000);","},150);");
        fs.writeFileSync(path.join(dir,f+".js"),src);
    }
    fs.writeFileSync(engine,[
        'const version=process.argv[2],log=m=>require("fs").appendFileSync('+JSON.stringify(trace)+',version+" "+m+"\\n");',
        'const send=m=>console.log(JSON.stringify(m));log("spawn");',
        'require("readline").createInterface({input:process.stdin}).on("line",line=>{',
        ' const {id,method,params:p}=JSON.parse(line);log(method);if(!id)return;',
        ' const thread={id:"chat",cwd:"D:/work",status:{type:method==="thread/read"&&version==="31.1.2"?"notLoaded":"idle"}};',
        ' const result=method==="thread/queue/list"?{data:[]}:method==="thread/loaded/list"?{data:["chat"]}:',
        ' method==="account/read"?{account:{email:"test@invalid"}}:{version,thread};send({id,result});',
        '});'
    ].join("\n"));
    const children=[];
    t.after(async()=>{
        for(const c of children)if(c.exitCode===null)c.stdin.end();
        for(let i=0;i<40&&fs.existsSync(file);i++)await sleep(100);
        if(!fs.existsSync(file))fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120});
    });
    async function client(){
        const c=spawn(process.execPath,[proxy],{cwd:dir,env,windowsHide:true});
        children.push(c);
        const iter=createInterface({input:c.stdout})[Symbol.asyncIterator]();
        let serial=0;
        const ask=async(method,params={})=>{
            c.stdin.write(JSON.stringify({id:++serial,method,params})+"\n");
            const m=JSON.parse((await iter.next()).value);assert.equal(m.id,serial);return m.result;
        };
        assert.equal((await ask("initialize")).version,"31.1.1");
        c.stdin.write('{"method":"initialized"}\n');
        await ask("thread/resume",{threadId:"chat"});
        return ask;
    }
    const clients=await Promise.all([client(),client()]);
    const old=JSON.parse(fs.readFileSync(file,"utf8"));
    fs.unlinkSync(path.join(first,"codex-code-mode-host.exe"));install("31.1.2");
    for(let i=0;i<55&&!fs.readFileSync(trace,"utf8").includes("31.1.2 thread/resume");i++)await sleep(100);
    assert.deepEqual(JSON.parse(fs.readFileSync(file,"utf8")),old);
    for(const ask of clients)assert.equal((await ask("thread/read",{threadId:"chat"})).version,"31.1.2");
    const list=fs.readFileSync(trace,"utf8").trim().split("\n");
    assert.equal(list.filter(l=>l.endsWith("spawn")).length,2);
    assert.equal(list.filter(l=>l==="31.1.2 thread/resume").length,1);
    assert.ok(!list.some(l=>l.includes("turn/")));
});
