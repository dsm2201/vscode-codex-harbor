"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {terminalOptions,recoverable}=require("../lib/deviceLogin");

function fixture(t) {
    const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"Handoff Device ")));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
    const store=path.join(dir,"storage"),ext=path.join(dir,"Official Codex");
    const id="Demo-100",codexHome=path.join(store,"profiles",id);
    const exe=path.join(ext,"bin","windows-x86_64","codex.exe");
    fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,"");
    fs.mkdirSync(codexHome,{recursive:true});
    const account={enabled:true,email:"demo@example.test",id,codexHome};
    const target={local:true,profile:"Test",signInOn:"Office",account};
    return {store,ext,exe,target,account};
}
test("The official CLI receives only fixed device login flags and the chosen local home",t=>{
    const {store,ext,exe,target,account}=fixture(t);
    const spec=terminalOptions(target,ext,store);
    assert.deepEqual(spec.shellArgs,["-c",'cli_auth_credentials_store="file"',"login","--device-auth"]);
    assert.equal(spec.shellPath,exe);
    assert.equal(spec.cwd,account.codexHome);
    assert.deepEqual(spec.env,{CODEX_HOME:account.codexHome,OPENAI_API_KEY:null,CODEX_API_KEY:null,ELECTRON_RUN_AS_NODE:null});
    assert.equal(spec.isTransient,true);
    assert.doesNotMatch(JSON.stringify(spec),/Office|demo@example.test/);
    for(const issue of ["login","expired","revoked"])assert.ok(recoverable(issue));
    for(const issue of ["ok","limited","timeout","mismatch","noUsage","network"])assert.ok(!recoverable(issue));
});
test("Invalid account, different home, SSH, missing CLI, and redirected credentials all fail closed",t=>{
    const {store,ext,exe,target,account}=fixture(t);
    for(const a of [{id:undefined},{id:"../evil"},{id:"."},{enabled:false},{email:" "},{codexHome:ext}])
        assert.throws(()=>terminalOptions({...target,account:{...account,...a}},ext,store));
    for(const override of [{local:false},{signInOn:null},{account:null}])
        assert.throws(()=>terminalOptions({...target,...override},ext,store));
    const file=path.join(account.codexHome,"auth.json");
    fs.linkSync(exe,file);
    assert.throws(()=>terminalOptions(target,ext,store));
    fs.unlinkSync(file);fs.unlinkSync(exe);
    assert.throws(()=>terminalOptions(target,ext,store));
});
