"use strict";
const fs=require("node:fs"),path=require("node:path"),{spawn,execFileSync}=require("node:child_process"),os=require("node:os");
// Disposable VS Code instance. Only local screenshots in the printed temporary directory.
// This test uses a stub Codex extension. Do not publish the captures from device diagnostics.
const editor=path.join(process.env.LOCALAPPDATA,"Programs","Microsoft VS Code","Code.exe");
const chats=process.argv.includes("--chats");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-ui-")),dir=path.join(root,"test"),report=path.join(root,"report"),done=path.join(root,"done");
const user=path.join(root,"data"),extensions=path.join(root,"extensions"),unpack=path.join(extensions,"package");
const env={...process.env,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root};
for(const k of Object.keys(env))if(/^(VSCODE_|CODEX_)/i.test(k)||k==="ELECTRON_RUN_AS_NODE")delete env[k];
for(const d of [dir,unpack,path.join(user,"User")])fs.mkdirSync(d,{recursive:true});
const vsix=path.join(process.cwd(),"release","codex-handoff-"+require(path.resolve("package.json")).version+".vsix");
execFileSync("tar.exe",["-xf",vsix,"-C",unpack],{windowsHide:true});
fs.renameSync(path.join(unpack,"extension"),path.join(extensions,"dsm2201.codex-handoff"));
fs.writeFileSync(path.join(user,"User/settings.json"),JSON.stringify({"workbench.startupEditor":"none","workbench.secondarySideBar.defaultVisibility":"hidden","workbench.activityBar.location":"hidden","workbench.editor.showTabs":"multiple","workbench.sideBar.location":"left","workbench.tips.enabled":false,"telemetry.telemetryLevel":"off","extensions.autoCheckUpdates":false,"extensions.autoUpdate":false,"update.mode":"none","workbench.colorTheme":"Default Dark Modern","workbench.panel.defaultLocation":"bottom"}));
fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name:"chatgpt",publisher:"openai",version:"0.0.1",main:"./index.js",activationEvents:["onStartupFinished"],engines:{vscode:"^1.96.0"}}));
const workspace=chats?require("./homeFixture").prepare({root,user,extensions,dir}):null;
function fixture({root,report,done,workspace}){
    const vs=require("vscode"),fs=require("fs"),path=require("path");
    exports.activate=async function(ctx){
        if(workspace)return require("./homeFixture").activate(ctx,{root,report,done,workspace});
        const {window,commands}=vs,run=(...a)=>commands.executeCommand(...a),pause=ms=>new Promise(r=>setTimeout(r,ms));
        try{
            const ext=vs.extensions.getExtension("dsm2201.codex-handoff");
            if(!ext||!ctx.globalStorageUri.fsPath.toLowerCase().startsWith(root.toLowerCase())||require("os").homedir().toLowerCase()!==root.toLowerCase())throw Error("isolation");
            await ext.activate();
            await run("workbench.action.closeSidebar"); await run("workbench.action.closeAuxiliaryBar");
            await run("workbench.action.closeAllEditors");
            const steps=["codexHarbor.open","codexHarbor.profiles","codexHarbor.skills","codexHandoff.health","codexHandoff.setup","codexHarbor.updates","codexHarbor.open"];
            for(const [index,action] of steps.entries()){
                if(fs.existsSync(done))break;
                await run(action);
                await pause(950);
                const tabs=window.tabGroups.all.flatMap(g=>g.tabs.map(t=>t.label));
                if(tabs.filter(t=>t==="Codex Harbor").length!==1)throw Error("Tabs "+JSON.stringify(tabs));
                fs.writeFileSync(report+index,"ok");
                for(let i=0;i<120&&!fs.existsSync(done)&&!fs.existsSync(done+index);i++)await pause(150);
            }
        }catch(e){fs.writeFileSync(report,e.stack);}
        await run("workbench.action.closeWindow");
    };
}
fs.writeFileSync(path.join(dir,"index.js"),"("+fixture.toString()+")("+JSON.stringify({root,report,done,workspace})+");");
console.log(root);
const child=spawn(editor,["--new-window","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--disable-workspace-trust","--disable-updates","--skip-welcome","--skip-release-notes","--user-data-dir",user,"--extensions-dir",extensions,"--extensionDevelopmentPath="+dir,...(workspace?[workspace]:[])],{env,stdio:"ignore",windowsHide:true});
child.unref();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(i){
    for(let n=0;n<150;n++){
        if(fs.existsSync(report))throw Error(fs.readFileSync(report,"utf8"));
        if(fs.existsSync(report+i))return;
        await sleep(200);
    }
    throw Error("No step "+i);
}
(async()=>{
 await wait(0);
 const port=parseInt(fs.readFileSync(path.join(user,"DevToolsActivePort"),"utf8"));
 const tabs=await (await fetch("http://127.0.0.1:"+port+"/json")).json();
 const view=tabs.find(x=>x.type==="page"&&x.url.includes("workbench"));
 const ws=new WebSocket(view.webSocketDebuggerUrl);
 await new Promise(r=>ws.onopen=r);
 let id=0;
 const send=(method,params)=>new Promise((resolve,reject)=>{const ticket=++id;ws.onmessage=({data})=>{const m=JSON.parse(data);if(m.id===ticket)m.error?reject(m.error):resolve(m.result)};ws.send(JSON.stringify({id:ticket,method,params}))});
 await send("Emulation.setDeviceMetricsOverride",{width:840,height:940,deviceScaleFactor:1,mobile:false});
 for(let i=0;i<(chats?3:7);i++){
    await wait(i);
    if(i===6||chats&&i===1)await send("Emulation.setDeviceMetricsOverride",{width:525,height:770,deviceScaleFactor:1,mobile:false});
    await sleep(475);
    const {result:r}=await send("Runtime.evaluate",{expression:'document.querySelector(".part.statusbar")?.innerText',returnByValue:true});
    if(chats&&i===2&&!r.value.includes("42%"))throw Error("Missing context reading: "+r.value);
    console.log("section",i,i===0||chats&&i===2?r.value:"ok");
    const {data}=await send("Page.captureScreenshot",{format:"png"});
    fs.writeFileSync(path.join(root,i+".png"),Buffer.from(data,"base64"));
    fs.writeFileSync(done+i,"yes");
 }
 ws.close();
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{fs.writeFileSync(done,"done");setTimeout(()=>process.exit(process.exitCode||0),500).unref()});
