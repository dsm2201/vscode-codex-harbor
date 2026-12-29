"use strict";
// Real workbench and native editor groups with a disposable conversation provider.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),{spawn}=require("node:child_process");
const root=fs.mkdtempSync(path.join(os.tmpdir(),"handoff-isolated-")),dir=path.join(root,"extension");
fs.mkdirSync(dir);
const report=path.join(root,"result.json"),lib=path.resolve(__dirname,"../lib");
fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name:"handoff-columns-test",publisher:"test",version:"0.1.0",main:"./index.js",activationEvents:["onStartupFinished"],engines:{vscode:"^1.96.0"},
    contributes:{customEditors:[{viewType:"chatgpt.conversationEditor",displayName:"Test Desk",selector:[{filenamePattern:"*.test-handoff"}],priority:"option"}]}}));
function test(opts){
    const vs=require("vscode"),fs=require("fs"),assert=require("assert/strict"),{randomUUID}=require("crypto");
    exports.activate=async function(ctx){
        const {window:w,commands}=vs,run=(...a)=>commands.executeCommand(...a),pause=ms=>new Promise(r=>setTimeout(r,ms));
        let result={};
        try{
            const {TYPE,tabId}=require(opts.lib+"/deskLayout");
            ctx.subscriptions.push(w.registerCustomEditorProvider(TYPE,{
                openCustomDocument(uri){return {uri,dispose(){}};},
                resolveCustomEditor(doc,panel){panel.webview.html="<p>QA</p>";}
            }));
            await run("workbench.action.closeAllEditors");
            await run("vscode.setEditorLayout",{orientation:0,groups:[{},{},{}]});
            const all=()=>w.tabGroups.all.slice().sort((x,y)=>x.viewColumn-y.viewColumn);
            const idAt=i=>tabId(all()[i]?.activeTab);
            const rows=[0,1,2].map(i=>({id:"h"+i,name:"host"+i,data:[{id:randomUUID(),host:"h"+i}]}));
            const initial=rows.map(h=>h.data[0].id);
            for(const [i,id] of initial.entries()){
                const uri=vs.Uri.from({scheme:"openai-codex",authority:"route",path:"/local/"+id});
                await run("vscode.openWith",uri,TYPE,{viewColumn:i+1,preview:false});
            }
            await pause(600);
            assert.deepEqual(initial,[0,1,2].map(idAt));
            const catalog={assertCurrent(){},read:(_spec,fn)=>fn((m,{threadId,next})=>m==="handoff/archivePrevious"?
                {archived:true,threadId,next}:{thread:{id:threadId,cwd:"D:/it/Mock",status:{type:"idle"}}})};
            const get=(k,d)=>ctx.workspaceState.get(k,d),save=(k,v)=>ctx.workspaceState.update(k,v);
            let captures=0,archived=0;
            const follow=require(opts.lib+"/columnTransfer").columnTransfer(vs,{state:()=>({catalog}),all,idAt,get,save,
                connected:()=>true,archived(){archived++;},
                deviceOf:t=>rows.find(h=>h.id===t?.host),item:id=>rows.flatMap(h=>h.data).find(t=>t.id===id),capture(){captures++;},refresh(){}});
            for(const i of [1,0,2]){
                const next=randomUUID(),key=initial[i],host=rows[i].id;
                const current=w.tabGroups.activeTabGroup.viewColumn;
                await Promise.all([0,1].map(()=>follow({key,next,host,state:"done"})));
                assert.equal(idAt(i),next);
                assert.equal(w.tabGroups.activeTabGroup.viewColumn,current,"unexpected focus change");
                for(let n=0;n<20&&all()[i].tabs.length>1;n++)await pause(50);
                assert.deepEqual(all()[i].tabs.map(tabId),[next]);
            }
            assert.equal(captures,3);assert.equal(archived,3);result={ok:true,groups:all().length,captures,archived};
        }catch(e){result={error:e.stack?.slice(0,480)};}
        fs.writeFileSync(opts.report,JSON.stringify(result));
        await run("workbench.action.closeWindow");
    };
}
fs.writeFileSync(path.join(dir,"index.js"),"("+test.toString()+")("+JSON.stringify({lib,report})+");");
const env={...process.env};
for(const k of Object.keys(env))if(k.startsWith("VSCODE_")||k==="ELECTRON_RUN_AS_NODE")delete env[k];
const child=spawn(path.join(env.LOCALAPPDATA,"Programs/Microsoft VS Code/Code.exe"),["--new-window","--disable-workspace-trust","--disable-updates","--skip-welcome","--skip-release-notes","--user-data-dir",path.join(root,"user"),"--extensions-dir",path.join(root,"extensions"),"--extensionDevelopmentPath="+dir],{env,stdio:"ignore",windowsHide:true});
child.unref();
let n=0;
const poll=setInterval(()=>{
    if(!fs.existsSync(report)&&++n<90)return;
    clearInterval(poll);
    const status=fs.existsSync(report)?JSON.parse(fs.readFileSync(report,"utf8")):{error:"timeout"};
    console.log(status);if(!status.ok)process.exitCode=1;
},500);
