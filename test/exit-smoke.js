"use strict";
// Exercise the real Windows main-process lifetime and extension reload in
// a disposable editor. Substitute only the modal answer and actual tray launch.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {execFileSync,spawn}=require("node:child_process");
const assert=require("node:assert/strict");
const {setTimeout:pause}=require("node:timers/promises");
const b=require("../lib/background");
function fixture({root,background}){
    const vs=require("vscode"),fs=require("fs"),path=require("path");
    const {offerExit,version,file}=require(background);
    exports.activate=async ctx=>{
        if(!ctx.globalStorageUri.fsPath.toLowerCase().startsWith(root.toLowerCase())||
            require("os").homedir().toLowerCase()!==root.toLowerCase())throw Error("isolation");
        const reload=fs.existsSync(path.join(root,"first"));
        try{
            const pid=Number(process.env.VSCODE_PID)||process.ppid;
            const c={format:1,version,scope:"1".repeat(64),origin:"https://stub.test.ts.net:18443",
                id:require("crypto").randomUUID(),startup:false,profile:null};
            const ticket=offerExit(root,c,null,pid);
            await new Promise(resolve=>setTimeout(resolve,3000));
            if(fs.existsSync(file(root,"answered"))||ticket.child.exitCode!==null)throw Error("early prompt or wrong editor PID");
            fs.writeFileSync(path.join(root,reload?"second":"first"),String(pid));
        }catch(e){fs.writeFileSync(path.join(root,"failure"),e.message);}
        await vs.commands.executeCommand(reload||fs.existsSync(path.join(root,"failure"))?"workbench.action.quit":"workbench.action.reloadWindow");
    };
}
async function main(){
    const base=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(base,"harbor-ui-exit-"));
    const {editor,env,flags,user,extensions}=require("./isolatedCode").isolatedCode(root);
    const dir=path.join(extensions,"test.exit");
    const source=fs.readFileSync(path.resolve(__dirname,"../scripts/HarborTray.cs"),"utf8");
    const stub=source.replace(/var answer=MessageBox\.Show\("Оставить[^;]+;/,
        'File.AppendAllText(Path.Combine(mobile,"answered"),"Y"); var answer=DialogResult.Yes;')
        .replace("if(!Offer(args))return 0;","Offer(args);return 0;");
    assert.ok(stub.includes('"answered"')&&stub.includes("Offer(args);return 0;")&&!stub.includes('MessageBox.Show("Оставить'));
    for(const d of [dir,path.dirname(b.tray(root)),path.join(user,"User")])fs.mkdirSync(d,{recursive:true});
    const cs=path.join(root,"tray.cs");
    fs.writeFileSync(cs,stub);
    execFileSync(path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),
        ["/nologo","/target:winexe","/codepage:65001","/out:"+b.tray(root),cs,path.resolve(__dirname,"../scripts/MobileProxy.cs"),
            "/reference:System.Security.dll","/reference:Microsoft.CSharp.dll","/reference:System.Drawing.dll","/reference:System.Windows.Forms.dll"],
        {windowsHide:true});
    fs.writeFileSync(path.join(user,"User","settings.json"),JSON.stringify({"update.mode":"none","extensions.autoCheckUpdates":false,
        "extensions.autoUpdate":false,"telemetry.telemetryLevel":"off","workbench.startupEditor":"none","window.confirmBeforeClose":"never"}));
    fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name:"exit",publisher:"test",version:"0.0.1",main:"./index.js",
        activationEvents:["onStartupFinished"],engines:{vscode:"^1.96.0"}}));
    fs.writeFileSync(path.join(dir,"index.js"),"("+fixture.toString()+")("+JSON.stringify({root,background:require.resolve("../lib/background")})+");");
    const child=spawn(editor,[...flags,"--new-window","--skip-welcome","--skip-release-notes"],{windowsHide:true,env,stdio:"ignore"});
    for(let i=0;i<450&&child.exitCode===null;i++)await pause(200);
    assert.equal(child.exitCode,0,"isolated editor did not exit");
    for(let i=0;i<35&&!b.config(root);i++)await pause(150);
    const read=n=>fs.readFileSync(path.join(root,n),"utf8");
    if(fs.existsSync(path.join(root,"failure")))throw Error(read("failure"));
    assert.equal(read("first"),read("second"));
    assert.equal(b.config(root)?.version,b.version);
    assert.equal(read("mobile/answered"),"Y");
    console.log("Isolated VS Code reload stayed silent, last exit prompted once and selected the installed tray.");
    if(path.dirname(fs.realpathSync.native(root))===base&&path.basename(root).startsWith("harbor-ui-exit-"))
        fs.rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:300});
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
