"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path");
const {activateHealth}=require("../lib/healthPanel");
function mock(t,applied=true,profileKey="a",recovery=false){
    const fs=require("node:fs");
    const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"handoff-panel-"));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const pin=path.join(root,"ssh-profile.json");
    let confirmed=false;
    const commands=new Map(),calls=[],events=[],visited=[];
    let handle,clip,closed;
    const terms=[],messages=[];
    const bar={show(){},hide(){}};
    const webview={asWebviewUri:v=>v,cspSource:"self",onDidReceiveMessage:f=>handle=f,
        postMessage:async data=>events.push(data)};
    const win={webview,visible:true,onDidDispose(){},dispose(){}};
    const vs={
        window:{createStatusBarItem:()=>bar,createWebviewPanel:()=>win,showInformationMessage:async (m,_opts,btn)=>{messages.push(m);return confirmed?btn:undefined;},
            createTerminal:opts=>{const term={opts,shown:0,show(){this.shown++;},dispose(){}};terms.push(term);return term;},
            onDidCloseTerminal:fn=>{closed=fn;return {dispose(){closed=undefined;}};},
            showQuickPick:async items=>confirmed?items.at(-1):undefined},
        commands:{registerCommand:(cmd,run)=>commands.set(cmd,run),executeCommand:async(...a)=>calls.push(a),
            getCommands:async()=>["codexAccountProfiles.continueWithDsm"]},
        env:{language:"ru-RU",clipboard:{writeText:async str=>{clip=str;}}},
        workspace:{isTrusted:true,getConfiguration:()=>({get:(_key,def)=>def}),onDidChangeConfiguration(){}},
        StatusBarAlignment:{Left:1},ViewColumn:{Active:1},Uri:{file:f=>f},ThemeColor:class{}
    };
    const context={extensionPath:path.resolve(__dirname,".."),subscriptions:[],globalStorageUri:{fsPath:root},globalState:new Map()};
    context.globalState.update=context.globalState.set;
    let issue="revoked";
    const preferences=path.join(root,"signin-devices.json");
    const snapshot=()=>({applied,switcher:recovery,name:"PC",pinned:fs.existsSync(pin),notices:[],targets:[
        {key:profileKey,local:true,active:recovery,profile:recovery?"Primary":"Desk",signInOn:fs.existsSync(preferences)?JSON.parse(fs.readFileSync(preferences,"utf8")).profiles[profileKey]:undefined,
            account:{enabled:true,id:"localId",codexHome:"privateHome",email:"personal@example.test"}},
        ...(recovery?[{key:"target",local:true,profile:"Backup",account:{id:"dsmId",enabled:true}}]:[]),
        {key:"b",local:false,profile:"Office",remote:{host:"privateHost"}}
    ]});
    const probe=async target=>{visited.push(target.key);return {issue,at:Date.now(),error:"privateDump",ok:!issue,login:!issue,catalog:!issue,usage:!issue};};
    const loginOptions=(target,ext)=>({id:target.account.id,ext});
    const health=activateHealth(vs,context,()=>"/test",{read:()=>"test"},{snapshot,probe,loginOptions});
    t.after(()=>{for(const entry of context.subscriptions)entry?.dispose?.();});
    commands.get(bar.command)();
    return {health,send:m=>handle(m),state:()=>events.filter(m=>m.kind==="render").at(-1),
        events,calls,visited,bar,terms,messages,close:term=>closed(term),clip:()=>clip,fix:()=>{issue=undefined;},
        confirm:(value=true)=>{confirmed=value;},pin};
}
test("chat picker rechecks only its selected local profile before device flow", {skip:process.platform!=="win32"},async t=>{
    const v=mock(t,true,"a");
    const profile={id:"localId",home:"privateHome",email:"personal@example.test"};
    let current=true,verified=0;
    const desk={note(){},current:()=>current,verified:()=>verified++};
    await v.health.signIn({...profile,id:"wrong"},desk);
    assert.equal(v.visited.length,0);
    await v.health.signIn(profile,desk);
    assert.equal(v.terms.length,0);
    v.confirm();current=false;
    await v.health.signIn(profile,desk);
    assert.equal(v.terms.length,0);
    current=true;await v.health.signIn(profile,desk);
    assert.equal(v.terms.length,1);
    assert.deepEqual(v.terms[0].opts,{id:"localId",ext:"/test"});
    v.fix();await v.close(v.terms[0]);assert.equal(verified,1);
    await v.health.signIn(profile,desk);assert.equal(verified,2);
    assert.equal(v.terms.length,1);assert.ok(v.visited.every(k=>k==="a"));
    assert.doesNotMatch(JSON.stringify(v.events),/localId|privateHome|personal@example.test/);
});
test("manual recovery is local and never accepts a destination from the panel",{skip:process.platform!=="win32"},async t=>{
    const v=mock(t,true,"a",true);
    await v.send({action:"start"});
    await v.send({action:"continueDsm",key:"a"});
    assert.deepEqual(v.calls,[]);
    await v.send({action:"retry",key:"a"});
    assert.equal(v.state().rows[0].recovery,true);
    assert.doesNotMatch(JSON.stringify(v.events),/localId|dsmId|privateHome/);
    await v.send({action:"continueDsm",key:"b"});
    await v.send({action:"continueDsm",key:"a",source:"fake",target:"arbitrary",command:"bad"});
    assert.deepEqual(v.calls,[["codexAccountProfiles.continueWithDsm","localId","dsmId"]]);
    v.fix();await v.send({action:"retry",key:"a"});await v.send({action:"continueDsm",key:"a"});
    assert.equal(v.calls.length,1);assert.equal(v.terms.length,0);
});
test("Device login confirms the local target, ignores webview path and verifies after the correct terminal closes",{skip:process.platform!=="win32"},async t=>{
    const key="1".repeat(24),v=mock(t,true,key);
    await v.send({action:"start"});await v.send({action:"all"});
    assert.equal(v.state().rows[0].guide.action,"auth");
    await v.send({action:"signInDevice",key,device:"untrusted"});
    assert.equal(v.state().rows[0].signInOn,undefined);
    v.confirm();await v.send({action:"signInDevice",key,device:"untrusted"});
    const profile=v.state().rows[0];
    assert.equal(profile.guide.device,"Office");
    assert.equal(profile.guide.action,"deviceLogin");
    v.confirm(false);await v.send({action:"repair",key});
    assert.equal(v.terms.length,0);
    v.confirm();await v.send({action:"repair",key,path:"untrusted"});
    assert.equal(v.terms.length,1);
    assert.deepEqual(v.terms[0].opts,{id:"localId",ext:"/test"});
    assert.equal(v.state().login,key);
    const visits=v.visited.length;
    await v.send({action:"all"});await v.send({action:"repair",key});
    await v.close({});await v.send({action:"showLogin"});
    assert.equal(v.terms[0].shown,2);assert.equal(v.visited.length,visits);assert.equal(v.terms.length,1);
    assert.deepEqual(v.calls,[]);
    v.fix();await v.close(v.terms[0]);
    assert.equal(v.visited.at(-1),key);assert.equal(v.visited.length,visits+1);
    assert.equal(v.state().login,undefined);assert.equal(v.state().rows[0].issue,"ok");
    assert.match(v.messages.at(-1),/Вход подтверждён/);
    assert.doesNotMatch(JSON.stringify(v.events),/localId|privateHost|personal@example.test|untrusted/);
});
test("Closing an unsuccessful sign-in terminal offers recovery again and never confirms access",{skip:process.platform!=="win32"},async t=>{
    const key="1".repeat(24),v=mock(t,true,key);
    v.confirm();await v.send({action:"all"});await v.send({action:"signInDevice",key});
    await v.send({action:"repair",key});await v.close(v.terms[0]);
    assert.equal(v.state().login,undefined);
    assert.equal(v.state().rows[0].issue,"revoked");
    assert.equal(v.state().rows[0].guide.action,"deviceLogin");
    assert.equal(v.messages.length,1);
    assert.deepEqual(v.calls,[]);
});
test("A profile that recovered in another window is never overwritten",{skip:process.platform!=="win32"},async t=>{
    const key="1".repeat(24),v=mock(t,true,key);
    v.confirm();await v.send({action:"all"});await v.send({action:"signInDevice",key});
    await v.send({action:"copy",key});
    assert.match(v.clip(),/^Office/);
    v.fix();await v.send({action:"repair",key});
    assert.equal(v.terms.length,0);assert.equal(v.state().rows[0].issue,"ok");
});
test("SSH choice requires confirmation and a verified local row, never a webview profile ID",{skip:process.platform!=="win32"},async t=>{
    const v=mock(t), fs=require("node:fs");
    await v.send({action:"start"});
    const choose=key=>v.send({action:"pin",key,accountId:"untrusted"});
    await v.send({action:"all"});
    await choose("a");assert.ok(!fs.existsSync(v.pin));
    v.confirm();await choose("a");assert.ok(!fs.existsSync(v.pin));
    v.fix();await v.send({action:"all"});
    await choose("b");assert.ok(!fs.existsSync(v.pin));
    await choose("a");assert.deepEqual(JSON.parse(fs.readFileSync(v.pin,"utf8")),{accountId:"localId"});
    assert.ok(v.state().pinned);assert.doesNotMatch(JSON.stringify(v.events),/localId/);
    await v.send({action:"unpin"});assert.ok(!fs.existsSync(v.pin));
});
test("Bilingual panel points to the right device and only permits local sign-in", {skip:process.platform!=="win32"},async t=>{
    const v=mock(t);
    await v.send({action:"start"});
    assert.equal(v.state().lang,"ru");assert.equal(v.visited.length,0);
    await v.send({action:"all"});
    assert.match(v.bar.text,/warning/);assert.match(v.bar.tooltip,/Сеанс отозван/);
    await v.send({action:"lang",lang:"en"});
    assert.equal(v.state().rows[0].guide.title,"Session revoked");
    await v.send({action:"repair",key:"b",command:"codexAccountProfiles.reauthenticateAccount"});
    assert.equal(v.calls.length,0);
    await v.send({action:"copy",key:"b"});
    assert.match(v.clip(),/Office.*Session revoked/);
    await v.send({action:"repair",key:"a",command:"anything"});
    assert.deepEqual(v.calls,[["codexAccountProfiles.reauthenticateAccount"]]);
    assert.doesNotMatch(JSON.stringify(v.events),/privateHome|privateHost|personal@example.test|privateDump/);
    v.fix();await v.send({action:"retry",key:"a"});
    assert.equal(v.state().summary.good,1);
    await v.send({action:"all"});assert.match(v.bar.text,/2\/2/);
});
test("Watch mode is opt-in and skips draft SSH destinations", {skip:process.platform!=="win32"},async t=>{
    const v=mock(t,false);
    await v.send({action:"start"});
    assert.equal(v.state().auto,false);
    await v.send({action:"auto",enabled:true});
    assert.deepEqual(v.visited,["a"]);
    await v.send({action:"auto",enabled:false});assert.equal(v.state().auto,false);
});
