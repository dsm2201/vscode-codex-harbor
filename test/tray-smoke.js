"use strict";
// Manual Windows integration check. Run the packaged tray inside an isolated
// temporary root. Replace the Tailscale transport in the staged test copy only.
// Does not enable real background access or create a login shortcut.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawn,execFileSync}=require("node:child_process");
const assert=require("node:assert/strict"),{randomUUID}=require("node:crypto");
const {setTimeout:pause}=require("node:timers/promises");
async function run(){
    const base=fs.realpathSync.native(os.tmpdir());
    const root=fs.mkdtempSync(path.join(base,"harbor-tray-"));
    const v=require("../package.json").version;
    let proc,done,second;
    try{
        execFileSync("tar.exe",["-xf",path.resolve(__dirname,"../release/codex-handoff-"+v+".vsix"),"-C",root],{windowsHide:true});
        const source=path.join(root,"extension");
        const b=require(path.join(source,"lib/background"));
        const {scopeFor}=require(path.join(source,"lib/mobileTrust"));
        const {save}=require(path.join(source,"lib/model"));
        b.install(root,source);
        const dir=path.join(b.edition(root,v),"lib");
        const origin="https://test.test.ts.net:18443",identity="b".repeat(24);
        const c={format:1,version:v,id:randomUUID(),scope:scopeFor("test",origin,[{id:"local",local:true}])(),origin,profile:null};
        save(b.file(root,"background.json"),c);
        save(b.file(root,"trusted-"+identity+".json"),{id:identity,scope:c.scope,version:1,name:"Stub",peer:"1".repeat(64),key:"2".repeat(64)});
        const stub=[
            'const fakeChild=require("node:child_process");',
            'fakeChild.spawn=(_exe,args)=>{',
            ' if(args[0]!=="serve")throw Error("unexpected process");',
            ' const stream=require("node:stream"),child=new (require("node:events").EventEmitter)();',
            ' Object.assign(child,{stdout:new stream.PassThrough(),stderr:new stream.PassThrough(),exitCode:null,kill(){this.exitCode=0}});',
            ' process.nextTick(()=>child.stdout.write("https://test.test.ts.net:18443"));return child;};',
            'require("./transport").exec=async(_exe,args)=>args[0]==="status"?JSON.stringify({BackendState:"Running",Self:{ID:"test",DNSName:"test.test.ts.net"}}):"{}";'
        ].join("\n");
        const script=path.join(dir,"standalone.js");
        fs.writeFileSync(script,stub+"\n"+fs.readFileSync(script,"utf8"));
        proc=spawn(b.tray(root),[],{windowsHide:true,cwd:root,stdio:"ignore",env:{...process.env,
            APPDATA:root,LOCALAPPDATA:root,USERPROFILE:root}});
        done=new Promise((ok,fail)=>{proc.once("exit",ok);proc.once("error",fail);});
        for(let i=0;i<80&&proc.exitCode===null&&b.state(root,c)!=="online";i++)await pause(150);
        assert.equal(b.state(root,c),"online","Packaged tray did not start its standalone worker");
        const before=fs.readFileSync(b.file(root,"worker.lock"),"utf8");
        const next={...c,id:randomUUID()};
        save(b.file(root,"background.json"),next);
        second=spawn(b.tray(root),["replace"],{windowsHide:true,cwd:root,stdio:"ignore",
            env:{...process.env,APPDATA:root,LOCALAPPDATA:root,USERPROFILE:root}});
        for(let i=0;i<100&&b.state(root,next)!=="online";i++)await pause(150);
        assert.equal(proc.exitCode,0);
        assert.equal(b.state(root,next),"online");
        assert.notEqual(fs.readFileSync(b.file(root,"worker.lock"),"utf8"),before);
        save(b.file(root,"stopped"),true);
        for(let i=0;i<60&&second.exitCode===null;i++)await pause(150);
        assert.equal(second.exitCode,0);
        assert.ok(!fs.existsSync(b.file(root,"worker.lock")));
        console.log("Packaged tray, exclusive replacement, private Serve stub and clean user stop passed");
    }finally{
        if(second&&second.exitCode===null){second.kill();await pause(600);}
        if(proc&&proc.exitCode===null){proc.kill();await done;await pause(600);}
        if(path.dirname(fs.realpathSync.native(root))===base)fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
