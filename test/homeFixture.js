"use strict";
// Disposable VSIX smoke fixture. No Codex service, account or remote desktop is involved.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const id="dsm2201.codex-handoff";
const pause=ms=>new Promise(r=>setTimeout(r,ms));
function prepare({root,user,extensions,dir}){
    const folder=path.join(user,"User/globalStorage",id);
    const copy=path.join(extensions,id);
    const layout=require("../lib/deskLayout");
    const file=path.join(folder,layout.NAME);
    fs.mkdirSync(path.join(folder,"Desk"),{recursive:true});
    fs.mkdirSync(path.join(root,"CodexHandoff/WindowDock"),{recursive:true});
    fs.writeFileSync(file,JSON.stringify(layout.workspace()));
    const stub=require(path.join(dir,"package.json"));
    stub.contributes={customEditors:[{viewType:layout.TYPE,displayName:"Test",selector:[{filenamePattern:"*.test-handoff"}],priority:"option"}]};
    fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify(stub));
    fs.copyFileSync(__filename,path.join(dir,"homeFixture.js"));
    const data=["Собрать отчёт за декабрь","Настроить уведомления","Проверить фильтры каталога","Обновить экран настроек","Поиск по истории"]
        .map((title,i)=>({id:require("node:crypto").randomUUID(),title,project:["Notes","Scheduler","Shop"][i%3],
            host:"local",cwd:folder,updatedAt:Math.floor(Date.now()/1000)-i*i*20000}));
    fs.writeFileSync(path.join(root,"threads"),JSON.stringify(data));
    function inject(root){
        const threads=JSON.parse(fs.readFileSync(path.join(root,"threads")));
        module.exports.Catalog=class{
            constructor(){
                this.dir=root;this.devices=[{id:"local",name:"Desktop",local:true,watch:()=>null},
                    {id:"remote",name:"Remote",local:false,watch:()=>null}];
            }
            assertCurrent(){}
            close(){}
            async home(spec,cursor,publish){
                if(!spec.local||cursor)throw Error("Non-local request");
                publish({data:threads});return false;
            }
            async verify(items,quick){
                if(!quick||items.length!==1||items[0].id!==threads[0].id)throw Error("Incorrect selection");
            }
        };
    }
    fs.appendFileSync(path.join(copy,"lib/deskCatalog.js"),"\n("+inject.toString()+")("+JSON.stringify(root)+");");
    // Interact with the packaged HTML and JS only inside the temporary installation.
    function click(){
        const timer=setInterval(()=>{
            const first=document.querySelector(".row");
            if(!first)return;
            clearInterval(timer);
            setTimeout(()=>{
                query.value="декабрь";
                query.dispatchEvent(new Event("input"));
                if(document.querySelectorAll(".row").length===1)document.querySelector(".row").click();
            },3000);
        },100);
    }
    fs.appendFileSync(path.join(copy,"ui/desk.home.js"),"\n("+click.toString()+")();");
    return file;
}
function activate(ctx,{root,report,done,workspace}){
    const vs=require("vscode"),win=vs.window;
    const run=(...a)=>vs.commands.executeCommand(...a);
    assert.equal(vs.workspace.workspaceFile?.fsPath.toLowerCase(),workspace.toLowerCase());
    assert.equal(require("os").homedir().toLowerCase(),root.toLowerCase());
    ctx.subscriptions.push(win.registerCustomEditorProvider("chatgpt.conversationEditor",{
        openCustomDocument(uri){return {uri,dispose(){}};},
        resolveCustomEditor(doc,panel){panel.webview.html="<p>QA</p>";}
    }));
    const wait=async condition=>{
        for(let i=0;i<140;i++){if(condition())return;await pause(100);}
        throw Error("Timed out. Open tabs "+win.tabGroups.all.map(g=>g.tabs.map(t=>t.label)));
    };
    setTimeout(async()=>{
        try{
            const data=JSON.parse(fs.readFileSync(path.join(root,"threads")));
            const tabs=()=>win.tabGroups.all.flatMap(g=>g.tabs);
            const list=()=>win.tabGroups.activeTabGroup.activeTab?.label==="Чаты";
            const opened=()=>tabs().length===1&&tabs()[0].input?.uri?.path==="/local/"+data[0].id;
            await vs.extensions.getExtension(id).activate();
            await run("workbench.action.closeSidebar");await run("workbench.action.closeAuxiliaryBar");
            for(let i=0;i<2;i++){
                if(i)fs.writeFileSync(path.join(root,"CodexHandoff/WindowDock/show-chats.id"),"f".repeat(32));
                await wait(list);await pause(900);
                fs.writeFileSync(report+i,"ok");await wait(()=>fs.existsSync(done+i));
                await wait(opened);
                assert.equal(win.tabGroups.all.length,1);
            }
            fs.writeFileSync(report+2,"ok");await wait(()=>fs.existsSync(done+2));
        }catch(e){fs.writeFileSync(report,e.stack);}
        finally{await run("workbench.action.closeWindow");}
    },30);
}
module.exports={prepare,activate};
