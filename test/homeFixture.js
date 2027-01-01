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
    const workspace=layout.workspace();
    workspace.settings["window.title"]=workspace.settings["window.title"].replace("Codex Harbor","Handoff Desk");
    fs.writeFileSync(file,JSON.stringify(workspace));
    const stub=require(path.join(dir,"package.json"));
    stub.contributes={customEditors:[{viewType:layout.TYPE,displayName:"Test",selector:[{filenamePattern:"*.test-handoff"}],priority:"option"}]};
    fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify(stub));
    fs.copyFileSync(__filename,path.join(dir,"homeFixture.js"));
    const data=["Собрать отчёт за декабрь","Настроить уведомления","Проверить фильтры каталога","Обновить экран настроек","Поиск по истории"]
        .map((title,i)=>({id:require("node:crypto").randomUUID(),title,project:["Notes","Scheduler","Shop"][i%3],
            host:"local",cwd:folder,updatedAt:Math.floor(Date.now()/1000)-i*i*20000}));
    data[0].family={group:"a".repeat(64),depth:1};
    data.push({...data[0],id:require("node:crypto").randomUUID(),updatedAt:data[4].updatedAt-5000,
        archived:true,title:"Предыдущий отчёт",family:{group:data[0].family.group,depth:0,original:"Первоначальный отчёт",leftAt:Date.now()-40000000}});
    fs.writeFileSync(path.join(root,"threads"),JSON.stringify(data));
    function inject(root){
        const threads=JSON.parse(fs.readFileSync(path.join(root,"threads")));
        module.exports.Catalog=class{
            constructor(){
                this.dir=root;this.devices=[{id:"local",name:"Desktop",local:true,watch:()=>null},
                    {id:"a".repeat(20),name:"Remote",local:false,watch:()=>null}];
            }
            assertCurrent(){}
            close(){}
            async home(spec,cursor,publish){
                if(!spec.local||cursor)throw Error("Non-local request");
                publish({data:threads.slice(0,-1)});
                publish({data:threads});return false;
            }
            async version(spec,profile,t,cursor,restore){
                if(!spec.local||!t.archived||restore)throw Error("Read-only preview expected");
                return cursor?{messages:[{user:true,text:"Первый вопрос"}]}:
                    {messages:[{user:true,text:"Подготовь отчёт"},{user:false,text:"Отчёт за декабрь готов."}],next:"earlier"};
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
                if(get("views").hidden||document.querySelectorAll(".row").length!==5)return;
                document.querySelector(".versions").click();
                if(document.querySelectorAll(".row").length!==1||!chats.textContent.includes("Первоначальный отчёт")||
                    !chats.textContent.includes("В прежних с")||get("scope").hidden)return;
                document.querySelector(".row").click();
                let earlier=false;
                const read=setInterval(()=>{
                    if(!preview||busy||get("resume").textContent!=="Восстановить и продолжить")return;
                    if(!earlier){earlier=true;get("earlier").click();return;}
                    if(!get("earlier").hidden||!get("messages").textContent.startsWith("ВыПервый вопрос"))return;
                    clearInterval(read);
                    get("back").click();get("recent").click();
                    query.value="декабрь";
                    query.dispatchEvent(new Event("input"));
                    if(document.querySelectorAll(".row").length===1)document.querySelector(".row").click();
                },150);
            },3000);
        },100);
    }
    fs.appendFileSync(path.join(copy,"ui/desk.home.js"),"\n("+click.toString()+")();");
    // Exercise the new page through its real controller, using two inert peers.
    function fakePeers(root){
        const threads=JSON.parse(fs.readFileSync(path.join(root,"threads")));
        module.exports.Bridge=class extends require("node:events").EventEmitter{
            constructor(spec){super();this.spec=spec;}
            async open(){this.connected=true;}
            disconnect(){this.connected=false;}
            async call(method,p){
                if(method!=="handoff/move"||p.op!=="board")throw Error("Read-only fixture");
                const machine=this.spec.id;
                const rows=threads.slice(machine==="local"?0:2,machine==="local"?2:5).map((t,i)=>({
                    ...t,project:{machine:i?machine:"a".repeat(20),user:"demo",name:"Remote",cwd:t.project},
                    state:i?"done":machine==="local"?"working":"waiting",running:!i,percent:i?12:42
                }));
                return {value:{protocol:1,machine,user:"demo",roots:[],rows}};
            }
        };
    }
    fs.appendFileSync(path.join(copy,"desk/connections.js"),"\n;("+fakePeers.toString()+")("+JSON.stringify(root)+");");
    function testPage(){
        const timer=setInterval(()=>{
            const list=document.getElementById("list"),box=document.getElementById("active");
            if(!list||list.querySelectorAll("article").length!==5||!list.textContent.includes("SSH · Remote")||
                !list.textContent.includes("42%")||!list.textContent.includes("Ждёт ответа")||
                list.querySelectorAll('[data-key$="/swap"]').length!==3)return;
            clearInterval(timer);box.click();
            if(list.querySelectorAll("article").length!==2)return;
            box.click();window.harborApi.postMessage({type:"fixtureOK"});
        },100);
    }
    fs.appendFileSync(path.join(copy,"ui/tasks.js"),"\n("+testPage.toString()+")();");
    const board=path.join(copy,"lib/taskBoard.js");
    fs.writeFileSync(board,fs.readFileSync(board,"utf8").replace("async function action(m){",
        'async function action(m){if(m.type==="fixtureOK")return fs.writeFileSync('+JSON.stringify(path.join(root,"tasksOK"))+',"ok");'));
    function checkOffice(){
        let step=0;
        const timer=setInterval(()=>{
            const app=document.getElementById("harbor-office");
            if(!app?.querySelector(".of-hint")?.textContent.includes("0 в работе"))return;
            if(step===0){
                if(!app.querySelector(".of-welcome")||!app.querySelector('.of-options option[value="@balanced"]'))return;
                step++;
                app.querySelector('[data-page="knowledge"]').click();return;
            }
            if(step===1){
                if(!app.querySelector(".of-body")?.innerText.includes("Создать хранилище")||app.querySelector(".of-orbit"))return;
                step++;
                app.querySelector('[data-page="roles"]').click();return;
            }
            if(step===2){
                if(!app.querySelector(".of-expertise .of-model"))return;
                step++;
                app.querySelector('[data-page="money"]').click();return;
            }
            if(!app.querySelector(".of-body")?.innerText.includes("Подключить Google"))return;
            if(app.scrollWidth>app.clientWidth+1)return;
            clearInterval(timer);
            app.querySelector('[data-page="jobs"]').click();
            app.querySelector(".of-compose textarea").value="Пример задания";
            app.querySelector(".of-compose button.of-accent").click();
        },150);
    }
    fs.appendFileSync(path.join(copy,"desk/public/office.js"),"\n;("+checkOffice.toString()+")();");
    const office=path.join(copy,"lib/officePanel.js");
    fs.writeFileSync(office,fs.readFileSync(office,"utf8").replace("const office=get();",
        'if(p.op==="financeStatus")fs.writeFileSync('+JSON.stringify(path.join(root,"officeOK"))+',"ok");const office=get();'));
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
            const harbor=vs.extensions.getExtension(id);
            await harbor.activate();
            const lib=path.join(harbor.extensionPath,"lib");
            const key=data[0].id,folder=path.join(root,".codex/sessions/2026/01/01");
            fs.mkdirSync(folder,{recursive:true});
            const file=path.join(folder,"rollout-2026-01-01T10-30-10-"+key+".jsonl");
            const event=(type,payload)=>JSON.stringify({timestamp:"2026-01-01T00:00:00Z",type,payload})+"\n";
            const sample=total_tokens=>event("event_msg",{type:"token_count",info:{
                last_token_usage:{total_tokens},model_context_window:100}});
            fs.writeFileSync(file,event("session_meta",{id:key})+sample(91)+event("compacted",{})+
                sample(12)+sample(92)+event("compacted",{})+sample(14)+sample(42));
            const history=await require(path.join(lib,"sessionUsage")).readUsage(file,key);
            assert.equal(history.compaction.count,2);
            const live=require(path.join(lib,"deskActivity")).activity(root,()=>{},{
                CODEX_ACCOUNT_PROFILES_HOST_PID:String(process.pid),
                CODEX_ACCOUNT_PROFILES_HOST_STARTED_AT:String(Date.now()-process.uptime()*1000)});
            live.note("local",key,"ready");
            live.event("local",key,{method:"handoff/history",params:{...history,baseline:0}});
            live.flush();
            await run("workbench.action.closeSidebar");await run("workbench.action.closeAuxiliaryBar");
            for(let i=0;i<2;i++){
                if(i)fs.writeFileSync(path.join(root,"CodexHandoff/WindowDock/show-chats.id"),"f".repeat(32));
                await wait(list);await pause(900);
                assert.equal(vs.workspace.getConfiguration("window").get("title"),"Codex Harbor · "+'$'+"{activeEditorShort}");
                fs.writeFileSync(report+i,"ok");await wait(()=>fs.existsSync(done+i));
                await wait(opened);
                assert.equal(win.tabGroups.all.length,1);
            }
            fs.writeFileSync(report+2,"ok");await wait(()=>fs.existsSync(done+2));
            // A native remote tab is absent from the local picker. Its
            // verified profile must follow the actual route even in one group.
            const host="a".repeat(20),remote=require("node:crypto").randomUUID();
            require(path.join(lib,"panelRoutes")).remember(root,[{id:remote,host}]);
            require(path.join(lib,"model")).save(path.join(root,"desk-live",process.pid+"-"+host+".json"),{
                started:Date.now()-process.uptime()*1000,router:process.pid,
                info:{label:"DemoProfile",at:Date.now(),windows:[{remaining:71,minutes:300}],models:[]}});
            const uri=vs.Uri.from({scheme:"openai-codex",authority:"route",path:"/local/"+remote});
            await run("vscode.openWith",uri,"chatgpt.conversationEditor",{preview:false});
            await wait(()=>win.tabGroups.activeTabGroup.activeTab?.input?.uri?.path===uri.path);
            fs.writeFileSync(report+3,"ok");await wait(()=>fs.existsSync(done+3));
            await run("codexHandoff.tasks");
            await wait(()=>fs.existsSync(path.join(root,"tasksOK")));
            fs.writeFileSync(report+4,"ok");await wait(()=>fs.existsSync(done+4));
            await run("codexHandoff.office");
            await wait(()=>fs.existsSync(path.join(root,"officeOK")));
            await pause(900);
            fs.writeFileSync(report+5,"ok");await wait(()=>fs.existsSync(done+5));
        }catch(e){fs.writeFileSync(report,e.stack);}
        finally{await run("workbench.action.closeWindow");}
    },30);
}
module.exports={prepare,activate};
