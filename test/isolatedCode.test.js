"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {isolatedCode}=require("./isolatedCode");

function fixture(t){
    const base=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-test-homes-"));
    t.after(()=>{
        assert.equal(path.dirname(base),path.resolve(os.tmpdir()));
        assert.ok(path.basename(base).startsWith("harbor-test-homes-"));
        fs.rmSync(base,{recursive:true,force:true,maxRetries:3});
    });
    const make=prefix=>fs.mkdtempSync(path.join(base,prefix));
    const real=make("normal-");
    return {real,make,parent:{HOME:real,Home:real,USERPROFILE:real,LOCALAPPDATA:real,APPDATA:real,
        HOMEPATH:real,VSCode_IPC_HOOK_CLI:"active",VSCODE_PORTABLE:real,CODEX_HOME:real,
        GITHUB_TOKEN:"unused",ELECTRON_RUN_AS_NODE:"1",PATH:"tools"}};
}
test("Disposable windows have independent GitHub stores and cannot inherit an active instance",t=>{
    const {parent,make,real}=fixture(t),copy={...parent};
    const stores=new Set();
    for(const [name,profile] of [["handoff-isolated-","user"],["handoff-isolated-","data"],["harbor-ui-","data"]]){
        const root=make(name);
        const {editor,env,flags,shared,user,extensions}=isolatedCode(root,profile,parent);
        assert.equal(editor,path.join(real,"Programs","Microsoft VS Code","Code.exe"));
        assert.equal(env.PATH,"tools");
        for(const k of ["HOME","USERPROFILE","LOCALAPPDATA","APPDATA"])assert.equal(env[k],root);
        assert.ok(!Object.values(env).includes(real));
        assert.ok(!Object.keys(env).some(k=>/^(VSCODE_|CODEX_|ELECTRON_|GITHUB_)/i.test(k)));
        for(const [key,expected] of [["--shared-data-dir",shared],["--user-data-dir",user],["--extensions-dir",extensions]]){
            assert.equal(flags.filter(a=>a===key).length,1);
            assert.equal(flags[flags.indexOf(key)+1],expected);
            assert.equal(path.dirname(expected),root);
        }
        assert.equal(new Set([shared,user,extensions]).size,3);
        assert.ok(flags.includes("--use-inmemory-secretstorage"));
        stores.add(shared);
    }
    assert.equal(stores.size,3);
    assert.deepEqual(parent,copy);
});
test("Fixture rejects a working profile, path escape and linked shared storage",t=>{
    const {parent,make,real}=fixture(t),root=make("handoff-isolated-");
    assert.throws(()=>isolatedCode(real,"data",parent));
    assert.throws(()=>isolatedCode(root,"../data",parent));
    fs.mkdirSync(path.join(root,"shared"));
    const link=path.join(root,"shared","sharedStorage");
    fs.symlinkSync(real,link,process.platform==="win32"?"junction":"dir");
    assert.throws(()=>isolatedCode(root,"user",parent));
    assert.deepEqual(fs.readdirSync(real),[]);
});
test("Windows editor fixtures and both preview launch paths explicitly isolate shared data",()=>{
    for(const file of ["columns-smoke.js","workbench.js","update-smoke.js","harbor-smoke.js"]){
        const code=fs.readFileSync(path.join(__dirname,file),"utf8");
        assert.match(code,/isolatedCode\(root/);
        assert.doesNotMatch(code,/--user-data-dir/);
        for(const launch of code.split("\n").filter(l=>/\bspawn(?:Sync)?\(editor,/.test(l))){
            assert.match(launch,/\.\.\.flags/);
            assert.match(launch,/\benv\b|spawnSync/);
        }
    }
    const preview=fs.readFileSync(path.resolve(__dirname,"../scripts/Preview.ps1"),"utf8");
    const invocations=preview.split("\n").filter(l=>l.includes("--user-data-dir"));
    assert.equal(invocations.length,2);
    for(const line of invocations)assert.match(line,/--shared-data-dir .*\$shared/);
});
