"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {createHarbor,seedProfiles,moduleContext,decorate}=require("../lib/harbor");
const {createUpdates}=require("../lib/updates");

async function scenario(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),"harbor-test-"));
    const globalState=new Map();
    globalState.update=globalState.set;
    const ctx={extensionUri:{fsPath:path.resolve(__dirname,"..")},subscriptions:[],globalState,globalStorageUri:{fsPath:root}};
    t.after(async()=>{for(const item of ctx.subscriptions)item.dispose();await fs.rm(root,{force:true,recursive:true});});
    return ctx;
}
test("profile metadata is imported once, preserving homes without copying authentication",async t=>{
    const ctx=await scenario(t);
    const home=ctx.globalStorageUri.fsPath,file=path.join(home,"accounts.json");
    const account={id:"a",name:"Example",enabled:true,priority:0,codexHome:path.join(home,"demo"),extra:"ignore"};
    await fs.writeFile(file,JSON.stringify({accounts:[account]}));
    await seedProfiles(ctx);
    const key="codexAccountProfiles.accounts",list=ctx.globalState.get(key);
    assert.equal(list.length,1);
    assert.equal(list[0].codexHome,account.codexHome);
    assert.ok(!("extra" in list[0]));
    await seedProfiles(ctx);
    assert.equal(ctx.globalState.get(key),list);
    assert.deepEqual(await fs.readdir(home),["accounts.json"]);
    for(const entries of [[],[account,account],[{...account,name:"changed"}],[{...account,codexHome:"relative"}],{}]){
        const content=JSON.stringify({accounts:entries});
        await fs.writeFile(file,content);
        await assert.rejects(seedProfiles(ctx));
        assert.equal(await fs.readFile(file,"utf8"),content);
    }
});
test("orphaned profile folders and corrupt registries block first startup",async t=>{
    const ctx=await scenario(t),dir=ctx.globalStorageUri.fsPath;
    await fs.mkdir(path.join(dir,"profiles","orphan"),{recursive:true});
    await assert.rejects(seedProfiles(ctx));
    await fs.writeFile(path.join(dir,"accounts.json"),"{");
    await assert.rejects(seedProfiles(ctx));
    assert.equal(ctx.globalState.size,0);
});
test("module contexts use extension assets and preserve legacy workspace and profile paths",async t=>{
    const parent=await scenario(t),root=parent.globalStorageUri.fsPath;
    parent.storageUri={fsPath:path.join(root,"workspace","harbor")};
    const Uri={joinPath:(u,...p)=>({fsPath:path.join(u.fsPath,...p)})};
    const child=moduleContext({Uri},parent,"profiles",{},"profiles-test");
    assert.equal(child.extensionPath,path.join(parent.extensionUri.fsPath,"profiles"));
    assert.equal(child.storageUri.fsPath,path.join(root,"workspace","profiles-test"));
    assert.equal(child.globalStorageUri.fsPath,path.join(root,"..","profiles-test"));
    assert.equal(child.subscriptions,parent.subscriptions);
});
test("one editor, no legacy module duplication, closed documents cannot send actions",async t=>{
    const ctx=await scenario(t);
    let count=0,received=0,receive,close,disposed=0;
    const buttons=new Map();
    class EventEmitter{
        listeners=new Set();
        event=fn=>{this.listeners.add(fn);return {dispose:()=>this.listeners.delete(fn)};};
        fire(item){for(const fn of this.listeners)fn(item);}
        dispose(){this.listeners.clear();}
    }
    const empty={dispose(){}};
    const vs={EventEmitter,StatusBarAlignment:{Left:1},ViewColumn:{Active:1},
        extensions:{getExtension:()=>({})},commands:{registerCommand:()=>empty,executeCommand:()=>assert.fail("Unexpected command")},
        workspace:{isTrusted:true,getConfiguration:()=>({get:(k,v)=>v}),onDidChangeConfiguration:()=>empty},
        Uri:{joinPath:(u,...p)=>({fsPath:path.join(u.fsPath,...p)})},
        window:{createStatusBarItem:(id,alignment,priority)=>{const b={priority,show(){},...empty};buttons.set(id,b);return b;},createWebviewPanel:()=>{
            count++;
            return {visible:true,webview:{onDidReceiveMessage:f=>receive=f,postMessage:()=>Promise.resolve(true)},
                reveal(){},dispose:()=>close(),onDidDispose:f=>close=f};
        }}};
    const hub=createHarbor(vs,ctx);
    await hub.start();
    const update=buttons.get("codexHarbor.updates");
    assert.equal(update.command,"codexHarbor.updates");
    assert.ok(update.priority>12.96&&update.priority<12.98,"update is between PC state and mobile, ahead of long labels");
    await hub.show("home");
    const a=hub.page("profiles");
    a.onDidDispose(()=>disposed++);
    a.webview.onDidReceiveMessage(()=>received++);
    receive({token:a.token,msg:{action:"first"}});
    await hub.show("skills");
    receive({token:a.token,msg:{action:"stale"}});
    await hub.show("profiles");
    assert.equal(count,1);
    assert.equal(received,1);
    assert.equal(disposed,1);
    assert.equal(await a.webview.postMessage({}),false);
    assert.throws(()=>decorate("<body>","home","wrong"));
});
test("checking by default never installs and a changed version needs a second click",{skip:process.platform!=="win32"},async t=>{
    const ctx=await scenario(t);
    const calls=[];
    let version="2.1.0";
    const service={latest:async()=>({version,notes:"<b>plain text</b>"}),installRelease:async c=>calls.push(c.version)};
    const hub=createUpdates({workspace:{isTrusted:true},window:{showInformationMessage(){}}},ctx,()=>{},()=>"ru",service);
    assert.equal(hub.model().auto,false);
    await hub.action({action:"checkRelease"});
    assert.equal(hub.model().notes,"<b>plain text</b>");
    version="2.2.0";
    await hub.action({action:"installRelease"});
    assert.equal(hub.model().target,version);
    assert.deepEqual(calls,[]);
    await hub.action({action:"installRelease"});
    assert.deepEqual(calls,[version]);
});
