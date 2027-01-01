"use strict";
const fs=require("node:fs"),path=require("node:path"),{spawn,execFileSync}=require("node:child_process"),os=require("node:os");
// Disposable VS Code instance. Only local screenshots in the printed temporary directory.
// This test uses a stub Codex extension. Do not publish the captures from device diagnostics.
const chats=process.argv.includes("--chats");
// Explicit opt-in for the public network smoke. No skill is approved.
const catalog=!chats&&process.argv.includes("--catalog");
const skills=!chats&&(catalog||process.argv.includes("--skills"));
const root=fs.mkdtempSync(path.join(os.tmpdir(),"harbor-ui-")),dir=path.join(root,"test"),report=path.join(root,"report"),done=path.join(root,"done");
const {editor,env,flags,user,extensions}=require("./isolatedCode").isolatedCode(root);
const unpack=path.join(extensions,"package");
for(const d of [dir,unpack,path.join(user,"User")])fs.mkdirSync(d,{recursive:true});
const vsix=path.join(process.cwd(),"release","codex-handoff-"+require(path.resolve("package.json")).version+".vsix");
execFileSync("tar.exe",["-xf",vsix,"-C",unpack],{windowsHide:true});
fs.renameSync(path.join(unpack,"extension"),path.join(extensions,"dsm2201.codex-handoff"));
fs.writeFileSync(path.join(user,"User/settings.json"),JSON.stringify({"workbench.startupEditor":"none","workbench.secondarySideBar.defaultVisibility":"hidden","workbench.activityBar.location":"hidden","workbench.editor.showTabs":"multiple","workbench.sideBar.location":"left","workbench.tips.enabled":false,"telemetry.telemetryLevel":"off","extensions.autoCheckUpdates":false,"extensions.autoUpdate":false,"update.mode":"none","workbench.colorTheme":"Default Dark Modern","workbench.panel.defaultLocation":"bottom"}));
fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name:"chatgpt",publisher:"openai",version:"0.0.1",main:"./index.js",activationEvents:["onStartupFinished"],engines:{vscode:"^1.96.0"}}));
const workspace=chats?require("./homeFixture").prepare({root,user,extensions,dir}):null;
if(skills){
    const store=require("../skills/lib/store").createStore(root);
    store.configure("example",[]);
    require("../skills/lib/preferences").edit(store,c=>{c.adopt=true;});
    const {evolve}=require("../skills/lib/store");
    store.save(evolve({id:"old-format",title:"Old format",description:"Test",body:"Original",sources:[]},"example","Initial"),null);
    fs.appendFileSync(store.skillFile("old-format"),"New text\n");
    store.writeLocal("harbor-status",{conflicts:[{id:"old-format",reason:"other · edited"}],failures:[],issues:[]});
    if(catalog){
        const demo=path.join(root,"it","Demo");
        fs.mkdirSync(demo,{recursive:true});
        fs.writeFileSync(path.join(demo,"index.html"),"<title>QA</title>");
        require("../skills/lib/preferences").pin(store,demo,{learn:true});
        require("../skills/lib/subscriptions").edit(store,p=>{p.enabled=true;});
    }
    fs.mkdirSync(store.fallback,{recursive:true});
    const sample=path.join(store.root,"sample");
    fs.mkdirSync(path.join(sample,"agents"),{recursive:true});
    fs.writeFileSync(path.join(sample,"SKILL.md"),"---\r\nname: sample\r\ndescription: Example\r\n---\r\n# Example\r\n");
    fs.writeFileSync(path.join(sample,"agents","openai.yaml"),"interface:\n  display_name: Sample\n");
}
function fixture({root,report,done,workspace,skills,catalog}){
    const vs=require("vscode"),fs=require("fs"),path=require("path");
    exports.activate=async function(ctx){
        if(workspace)return require("./homeFixture").activate(ctx,{root,report,done,workspace});
        const {window,commands}=vs,run=(...a)=>commands.executeCommand(...a),pause=ms=>new Promise(r=>setTimeout(r,ms));
        try{
            const ext=vs.extensions.getExtension("dsm2201.codex-handoff");
            if(!ext||!ctx.globalStorageUri.fsPath.toLowerCase().startsWith(root.toLowerCase())||require("os").homedir().toLowerCase()!==root.toLowerCase())throw Error("isolation");
            await ext.activate();
            if(!(await commands.getCommands()).includes("codexHarbor.mobileProxy"))throw Error("Missing mobile proxy settings");
            await run("workbench.action.closeSidebar"); await run("workbench.action.closeAuxiliaryBar");
            await run("workbench.action.closeAllEditors");
            const steps=["codexHarbor.open","codexHarbor.profiles","codexHarbor.skills","codexHandoff.health","codexHandoff.setup","codexHarbor.updates","codexHarbor.open"];
            for(const [index,action] of steps.entries()){
                if(fs.existsSync(done))break;
                if(skills&&index===6){
                    const state=path.join(root,".share-codex-skills");
                    const record=id=>path.join(state,"records-native",id+".json");
                    const read=file=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):null;
                    const waitFor=async(condition,stage,timeout)=>{
                        for(let i=0;i<timeout;i++){if(condition())return;await pause(200);}
                        throw Error("Skill automation timed out during "+stage);
                    };
                    await waitFor(()=>read(path.join(state,"harbor-status.json"))?.at,"startup",85);
                    const initial=read(record("sample"));
                    if(initial?.files.length!==2||initial.log.length!==1)throw Error("Missing packaged skill");
                    const legacy=path.join(state,"records","old-format.json");
                    const status=read(path.join(state,"harbor-status.json"));
                    if(read(legacy)?.log.length!==2||!read(legacy).body.includes("New text")||
                        status.issues.length||status.conflicts.length)throw Error("Single-file recovery failed");
                    fs.appendFileSync(path.join(root,".agents","skills","old-format","SKILL.md"),"Saved again\n");
                    const second=path.join(root,".codex","skills","second");
                    fs.mkdirSync(second);
                    const text="---\nname: second\ndescription: Second\n---\n# Second\n";
                    fs.writeFileSync(path.join(second,"SKILL.md"),text);
                    const agent=path.join(root,".agents","skills","sample","agents","openai.yaml");
                    fs.appendFileSync(agent,"policy:\n  allow_implicit_invocation: false\n");
                    await waitFor(()=>read(record("second"))&&read(record("sample"))?.log.length===2&&read(legacy)?.log.length===3,"file events",45);
                    if(read(record("sample")).files[1].text!==fs.readFileSync(agent,"utf8")||
                        read(record("second")).files[0].text!==text||fs.existsSync(path.join(root,".agents","skills","second")))
                        throw Error("Skill file or location changed");
                    if(catalog){
                        const status=()=>read(path.join(state,"catalog-check.json"));
                        await waitFor(()=>status()?.next&&!status().lease,"catalog",440);
                        const cache=read(path.join(state,"catalog-cache.json"));
                        if(status().error||!cache?.skills?.length||!status().notice||
                            fs.readdirSync(path.join(state,"records-native")).length!==2)
                            throw Error("Public catalog or approval boundary");
                        fs.writeFileSync(report+"catalog",String(cache.skills.length));
                    }
                }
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
fs.writeFileSync(path.join(dir,"index.js"),"("+fixture.toString()+")("+JSON.stringify({root,report,done,workspace,skills,catalog})+");");
console.log(root);
const child=spawn(editor,[...flags,"--new-window","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--disable-workspace-trust","--disable-updates","--skip-welcome","--skip-release-notes","--extensionDevelopmentPath="+dir,...(workspace?[workspace]:[])],{env,stdio:"ignore",windowsHide:true});
child.unref();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function wait(i){
    for(let n=0;n<(catalog&&i===6?520:150);n++){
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
 for(let i=0;i<(chats?6:7);i++){
    await wait(i);
    if(i===6||chats&&i===1)await send("Emulation.setDeviceMetricsOverride",{width:525,height:770,deviceScaleFactor:1,mobile:false});
    if(chats&&i===3)await send("Emulation.setDeviceMetricsOverride",{width:840,height:940,deviceScaleFactor:1,mobile:false});
    await sleep(475);
    const {result:r}=await send("Runtime.evaluate",{expression:'document.querySelector(".part.statusbar")?.innerText',returnByValue:true});
    if(chats&&i===2&&!r.value.includes("42%"))throw Error("Missing context reading: "+r.value);
    if(chats&&i===3&&(!r.value.includes("DemoProfile")||!r.value.includes("71%")||/Колонки|Фокус/.test(r.value)))
        throw Error("Unexpected remote status bar: "+r.value);
    console.log("section",i,i===0||chats&&i===2?r.value:"ok");
    if(skills&&i===6){
        const store=require("../skills/lib/store").createStore(root);
        const status=store.local("harbor-status");
        const expectWarning=async expected=>{
            for(let attempt=0;attempt<30;attempt++){
                const {result}=await send("Runtime.evaluate",{expression:
                    'Array.from(document.querySelectorAll(".part.statusbar [aria-label]"),n=>n.getAttribute("aria-label")).find(t=>t.includes("навыков")&&t.includes("DevSync"))',
                    returnByValue:true});
                if(result.value&&result.value.includes("other")===expected&&!result.value.includes("edited"))return;
                await sleep(200);
            }
            throw Error("Status bar missed the other window's report, expected warning "+expected);
        };
        const issue={...status,checked:Date.now(),conflicts:[{id:"old-format",reason:"other · edited"}]};
        store.writeLocal("harbor-status",issue,status);
        await expectWarning(true);
        store.writeLocal("harbor-status",status,issue);
        await expectWarning(false);
        console.log("Skill startup, legacy edit recovery, live status across windows, second root and policy update ok");
    }
    if(catalog&&i===6)console.log("Public catalog in isolated VS Code",fs.readFileSync(report+"catalog","utf8"),"skills, no installs");
    const {data}=await send("Page.captureScreenshot",{format:"png"});
    fs.writeFileSync(path.join(root,i+".png"),Buffer.from(data,"base64"));
    fs.writeFileSync(done+i,"yes");
 }
 ws.close();
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{fs.writeFileSync(done,"done");setTimeout(()=>process.exit(process.exitCode||0),500).unref()});
