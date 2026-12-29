"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {spawnSync}=require("node:child_process");
const {snapshot,row,chooseInbound,runtime,availablePeers,setSignInDevice}=require("../lib/health");
const {pinFile,ps,ps64,serverCommand}=require("../lib/transport");
const {load,save}=require("../lib/model");
const {guide}=require("../lib/guide");
const {reason}=require("../lib/diagnose");
function fixture(t){
    const base=fs.mkdtempSync(path.join(os.tmpdir(),"Handoff SSH "));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
    const parent=path.join(base,"Code","User","globalStorage");
    const store=path.join(parent,"tahaluh.tahaluh-codex-account-switcher");
    const root=path.join(parent,"dsm2201.codex-handoff");
    const accounts=["A","B"].map(id=>({id,name:"Local "+id,enabled:true,codexHome:path.join(store,"profiles",id)}));
    for(const a of accounts)fs.mkdirSync(a.codexHome,{recursive:true});
    const registry=path.join(store,"accounts.json");
    save(registry,{accounts});
    const pref=path.join(store,"selection.json");
    const snap=()=>snapshot({root,store,ext:base,cachePath:path.join(base,"unused")});
    const good={at:Date.now(),ok:true,login:true,catalog:true,usage:true};
    return {base,store,root,accounts,registry,pref,snap,good};
}
test("A recovery preference is local, independent of the SSH pin and only accepts a known peer",t=>{
    const {root,registry,accounts,pref,snap}=fixture(t);
    const file=path.join(root,"versions","v1","CodexHandoff.exe");
    save(file,{});save(path.join(root,"rollback.json"),{file});
    save(path.join(path.dirname(file),"config.json"),{mode:"switcher",remotes:[{host:"remote",name:"Laptop"}]});
    save(pinFile(root),{accountId:"B"});
    save(pref,{accountId:"A"});
    const s=snap(),[a,b,remote]=s.targets;
    for(const keys of [[a.key,b.key],[remote.key,a.key],[b.key,"other"]])
        assert.throws(()=>setSignInDevice(root,s,...keys));
    setSignInDevice(root,s,a.key,remote.key);
    const current=snap();
    assert.equal(current.targets[0].signInOn,"Laptop");
    assert.equal(current.targets[1].signInOn,undefined);
    assert.equal(current.targets[1].pinned,true);
    assert.deepEqual(load(pinFile(root)),{accountId:"B"});
    assert.deepEqual(load(pref),{accountId:"A"});
    assert.deepEqual(load(registry),{accounts});
    assert.deepEqual(load(path.join(root,"signin-devices.json")),{version:1,profiles:{[a.key]:"Laptop"}});
    setSignInDevice(root,current,a.key,null);
    assert.equal(snap().targets[0].signInOn,undefined);
});
test("Device sign-in is local and stays available even if a matching SSH profile is healthy",()=>{
    for(const lang of ["en","ru"])for(const issue of ["login","expired","revoked","mismatch"]){
        const r=row({key:"local",profile:"Desk",local:true,signInOn:"Office"},{at:Date.now(),issue},false);
        const remote=guide(lang,issue,r);
        const action=issue==="mismatch"?null:"deviceLogin";
        assert.equal(remote.action,action);assert.equal(remote.device,"Office");
        assert.doesNotMatch(remote.steps.join(" "),/RDP|Remote Desktop|Re-authenticate Profile/);
        if(action)assert.match(remote.steps.join(" "),/Office.*OpenAI/);
        const verified=guide(lang,issue,{...r,available:["Office"]});
        assert.equal(verified.action,action);if(action)assert.match(verified.steps.join(" "),/· Office/);
        assert.equal(guide(lang,issue,{...r,local:false}).action,null);
        assert.equal(guide(lang,issue,{...r,signInOn:undefined}).action,"auth");
        assert.equal(r.issue,issue);
    }
});
test("Pin belongs to this machine only and never modifies a switcher preference",t=>{
    const {root,store,accounts,registry,pref,snap,good}=fixture(t);
    const current=snap();
    const [a,b]=current.targets;
    assert.equal(a.inbound,true);assert.equal(a.pinned,false);
    const pin=(key,probe)=>chooseInbound(root,current,key,probe);
    for(const invalid of [{...good,at:1},{...good,usage:false},{...good,ok:false},undefined]){
        assert.throws(()=>pin(b.key,invalid));
    }
    assert.throws(()=>pin("unknown",good));
    assert.equal(fs.existsSync(pinFile(root)),false);
    pin(b.key,good);
    assert.deepEqual(load(pinFile(root)),{accountId:"B"});
    assert.equal(fs.existsSync(pref),false);
    save(pref,{accountId:"A"});
    const safe=row(snap().targets[1],good,false);
    assert.ok(safe.inbound&&safe.pinned);
    assert.doesNotMatch(JSON.stringify(safe),/accountId|codexHome|globalStorage/);
    accounts[1].enabled=false;
    save(registry,{accounts});
    assert.ok(snap().notices.includes("sshProfile"));
    assert.equal(snap().targets[0].inbound,false);
    assert.throws(()=>chooseInbound(root,snap(),b.key,good));
    chooseInbound(root,snap(),null);
    assert.ok(snap().targets[0].inbound);
    assert.deepEqual(load(pref),{accountId:"A"});
    assert.deepEqual(load(registry),{accounts});
    assert.ok(!fs.existsSync(path.join(store,"auth.json")));
});
test("A torn runtime hint is not a sign-in failure. Remote repair points to SSH on the owner",t=>{
    const {store}=fixture(t);
    fs.writeFileSync(path.join(store,"launcher.json"),Buffer.alloc(10));
    assert.deepEqual(runtime(store,Date.now()),{});
    for(const lang of ["en","ru"]){
        const auth=guide(lang,"login",{local:false});
        assert.match(auth.title,/SSH/);assert.equal(auth.action,null);
        assert.match(auth.steps.join("\n"),/Handoff/);
        assert.match(guide(lang,reason("HANDOFF_PIN"),{local:false}).title,/SSH/);
    }
});
test("Only unique email matches with a fresh successful check show a remote alternative",t=>{
    const {root,registry,accounts,snap,good}=fixture(t);
    const file=path.join(root,"versions","v1","CodexHandoff.exe");
    save(file,{});save(path.join(root,"rollback.json"),{file});
    save(path.join(path.dirname(file),"config.json"),{mode:"switcher",remotes:[{host:"remote",name:"Laptop"}]});
    accounts[0].email="desk@example.test";save(registry,{accounts});
    const [a,,peer]=snap().targets;
    const match=peer.matchProfile(" Desk@example.test ");
    assert.equal(match.key,a.key);
    assert.equal(peer.matchProfile("different@example.test"),undefined);
    const r={...good,matchKey:match.key};
    function hint(probe,running=false){
        const rows=[row(a,{at:good.at,issue:"login"},false),row(peer,probe,running)];
        availablePeers(rows,new Map([[peer.key,probe]]));
        assert.doesNotMatch(JSON.stringify(rows),/example.test|matchKey/);
        assert.equal(rows[0].issue,"login");
        return rows[0].available;
    }
    assert.deepEqual(hint(r),["Laptop"]);
    assert.deepEqual(hint(r,true),[]);
    assert.deepEqual(hint({...r,issue:"revoked"}),[]);
    assert.deepEqual(hint({...r,at:1}),[]);
    assert.deepEqual(hint({...r,matchKey:"other"}),[]);
    accounts[1].email=accounts[0].email;save(registry,{accounts});
    assert.equal(snap().targets[2].matchProfile(accounts[0].email),undefined);
});
test("Classify 401 with expired token details without exposing the diagnostic stream",async()=>{
    const {spawn}=require("node:child_process");
    const {rpcTest}=require("../lib/check");
    const child=spawn(process.execPath,["-e",[
        "process.stderr.write('token expired secret-detail');",
        "require('node:readline').createInterface({input:process.stdin}).on('line',s=>{",
        "const {id}=JSON.parse(s);if(id)console.log(JSON.stringify(id===1?{id,result:{}}:{id,error:{message:'401 Unauthorized private-example'}}));});"
    ].join("\n")],{windowsHide:true});
    const r=await rpcTest(child,{},4000,{deep:true});
    assert.equal(r.issue,"expired");assert.doesNotMatch(JSON.stringify(r),/secret-detail|private-example/);
});
test("Actual Windows SSH command uses the local pin, respects direct mode and refuses stale pins",
    {skip:process.platform!=="win32"},t=>{
    const {base,accounts,registry,root,pref}=fixture(t);
    const cli=path.join(base,".vscode","extensions","openai.chatgpt-1.0.0","bin","windows-x86_64","codex.exe");
    fs.mkdirSync(path.dirname(cli),{recursive:true});fs.writeFileSync(cli,"");
    const dir=path.join(base,".vscode","extensions"),relativeLocation="dsm2201.codex-handoff-0.7.0";
    save(path.join(dir,"extensions.json"),[{identifier:{id:"dsm2201.codex-handoff"},relativeLocation}]);
    save(path.join(dir,relativeLocation,"assets","HandoffRelay.exe"),{});
    function run(mode="auto"){
        const cmd=serverCommand({host:"demo",mode});
        assert.ok(cmd.length<7600);
        const script=Buffer.from(cmd.split(" ").pop(),"base64").toString("utf16le");
        assert.equal(script.split("\n").pop(),"& $bridge");
        const fixtureScript=script.slice(0,script.lastIndexOf("\n"))+
            "\n[Console]::Write([string]$env:HANDOFF_PROFILE_HOME)";
        const env={...process.env,USERPROFILE:base,APPDATA:base,CODEX_HOME:"direct"};
        return spawnSync(ps,["-NoLogo","-NoProfile","-NonInteractive","-EncodedCommand",ps64(fixtureScript)],
            {encoding:"utf8",env,windowsHide:true});
    }
    assert.equal(run().stdout,accounts[0].codexHome);
    save(pref,{accountId:"B"});
    assert.equal(run().stdout,accounts[1].codexHome);
    save(pinFile(root),{accountId:"A"});
    assert.equal(run("switcher").stdout,accounts[0].codexHome);
    assert.equal(run("direct").stdout,"");
    accounts[0].enabled=false;save(registry,{accounts});
    assert.match(run().stderr,/HANDOFF_PIN/);
    fs.writeFileSync(pinFile(root),"{");
    assert.match(run().stderr,/HANDOFF_PIN/);
    fs.unlinkSync(registry);
    assert.match(run().stderr,/HANDOFF_PIN/);
});
