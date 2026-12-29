"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {execFileSync,spawnSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");

test("recovery task starts a packaged GUI host directly",()=>{
    const script=read("scripts/RecoveryTask.ps1");
    assert.match(script,/New-ScheduledTaskAction -Execute \$hostFile -WorkingDirectory \$runner/);
    assert.doesNotMatch(script,/powershell\.exe|cmd\.exe/i);
    assert.match(read(".vscodeignore"),/!assets\/SnapshotHost\.exe/);
    assert.match(read("scripts/build.js"),/"SnapshotHost"/);
});

test("console-free snapshots preserve exit codes, working directory and allowed arguments",
    {skip:process.platform!=="win32"},t=>{
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"harbor snapshot "));
    t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    const exe=path.join(tmp,"SnapshotHost.exe");
    execFileSync(path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),
        ["/nologo","/target:winexe","/out:"+exe,path.join(root,"scripts","SnapshotHost.cs")],{windowsHide:true});
    const pe=fs.readFileSync(exe);
    assert.equal(pe.readUInt16LE(pe.readUInt32LE(60)+24+68),2); // IMAGE_SUBSYSTEM_WINDOWS_GUI
    for(const dir of ["runner","managed-v1","unrelated"]){
        const cwd=path.join(tmp,dir);
        fs.mkdirSync(cwd);
        const host=path.join(cwd,"SnapshotHost.exe"),marker=path.join(cwd,"result.json");
        fs.copyFileSync(exe,host);
        const run=(args,expected)=>{
            fs.rmSync(marker,{force:true});
            const result=spawnSync(host,args,{cwd:tmp,windowsHide:true,timeout:10000,
                env:{...process.env,NODE_OPTIONS:"--invalid-option",NODE_PATH:tmp}});
            assert.ifError(result.error);
            assert.equal(result.status,expected);
            if(expected!==23)return assert.ok(!fs.existsSync(marker));
            const saved=JSON.parse(fs.readFileSync(marker,"utf8"));
            assert.equal(saved.cwd.toLowerCase(),cwd.toLowerCase());
            assert.equal(saved.injected,false);
            return saved;
        };
        if(dir==="unrelated"){run([],64);continue;}
        const managed=dir==="managed-v1",valid=managed?["workstation"]:[];
        run(valid,66);
        fs.writeFileSync(path.join(cwd,managed?"run.js":"snapshots.js"),`
            require("node:fs").writeFileSync("result.json",JSON.stringify({
                cwd:process.cwd(),args:process.argv.slice(2),flags:process.execArgv,
                injected:Boolean(process.env.NODE_OPTIONS||process.env.NODE_PATH)
            }));
            process.exitCode=23;
        `);
        assert.deepEqual(run(valid,23).args,valid);
        run(["--eval"],64);
        if(!managed){run(["workstation"],64);continue;}
        run([],64);
        run(["host & bogus"],64);
        run(["host","--only","../file"],64);
        run(["host","--proxy","--proxy"],64);
        assert.deepEqual(run(["host","--only","test-project"],23).args,["host","test-project"]);
        if(process.allowedNodeEnvironmentFlags.has("--use-env-proxy")){
            const proxy=run(["host","--proxy","--only","test-project"],23);
            assert.deepEqual(proxy.args,["host","test-project"]);
            assert.deepEqual(proxy.flags,["--use-env-proxy"]);
        }
    }
});
