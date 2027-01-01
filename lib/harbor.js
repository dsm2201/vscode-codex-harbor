"use strict";
const path=require("node:path"), fs=require("node:fs"), crypto=require("node:crypto");
const profileId="tahaluh.tahaluh-codex-account-switcher";
const skillsId="local-workbench.share-codex-skills";
const accountsKey="codexAccountProfiles.accounts";
const tabs={home:"Обзор",tasks:"Задачи",profiles:"Аккаунты",skills:"Навыки",devices:"Компьютеры",setup:"Настройка",updates:"Обновления"};
const threshold=[0,60,70,75,80,85,90,95,100];
const nonce=()=>crypto.randomBytes(18).toString("base64");

function moduleContext(vscode,context,folder,harbor,identity){
    const extensionUri=vscode.Uri.joinPath(context.extensionUri,folder);
    const props={extensionUri,extensionPath:extensionUri.fsPath,harbor};
    if(identity){
        for(const key of ["globalStorageUri","storageUri"]){
            const uri=context[key];
            if(uri)props[key]=vscode.Uri.joinPath(uri,"..",identity);
        }
    }
    return Object.create(context,Object.fromEntries(Object.entries(props).map(([k,value])=>[k,{value}])));
}

// Read only launcher metadata. Never move or duplicate profile homes, tokens or history.
async function seedProfiles(context){
    const dir=context.globalStorageUri.fsPath;
    const saved=context.globalState.get(accountsKey);
    const registry=path.join(dir,"accounts.json");
    let rows;
    try{rows=JSON.parse(await fs.promises.readFile(registry,"utf8")).accounts;}
    catch(e){
        if(e.code!=="ENOENT")throw e;
        const homes=await fs.promises.readdir(path.join(dir,"profiles")).catch(err=>{if(err.code==="ENOENT")return [];throw err;});
        if(!saved?.length&&homes.length)throw Error("Missing profile registry");
        return;
    }
    const ids=new Set();
    if(!Array.isArray(rows))throw Error("Invalid profile registry");
    const accounts=rows.map((entry,i)=>{
        const {id,name,codexHome,enabled,email,planType,priority}=entry;
        if(typeof id!=="string"||!id.trim()||ids.has(id)||typeof name!=="string"||!name.trim()||
            typeof codexHome!=="string"||!path.isAbsolute(codexHome)||typeof enabled!=="boolean")throw Error("Invalid profile");
        ids.add(id);
        return {id,name,codexHome,enabled,email,planType,priority:Number.isFinite(priority)?priority:i};
    });
    if(saved?.length){
        if(saved.length!==accounts.length||accounts.some(row=>!saved.some(s=>s.id===row.id&&s.name===row.name&&
            s.codexHome===row.codexHome&&(s.enabled&&s.importStatus!=="needsLogin")===row.enabled)))throw Error("Conflicting profile registries");
    }else if(accounts.length)await context.globalState.update(accountsKey,accounts);
}

// A page lives only until the next section opens. Each document has a distinct routing token.
function decorate(html,id,token){
    const key=/script-src 'nonce-([^']+)'/.exec(html)?.[1];
    if(!key||!Object.hasOwn(tabs,id))throw Error("Invalid Harbor document");
    const items=Object.entries(tabs).map(([key,title])=>'<button type="button" data-tab="'+key+'"'+
        (key===id?' aria-current="page"':'')+'>'+title+'</button>').join("");
    const style=fs.readFileSync(path.join(__dirname,"../ui/harbor.css"),"utf8");
    const setup=fs.readFileSync(path.join(__dirname,"../ui/harbor.js"),"utf8");
    if(!html.includes("style-src 'unsafe-inline'"))html=html.replace("style-src ","style-src 'nonce-"+key+"' ");
    const top='<div id="harbor" aria-label="Codex Harbor" role="navigation" data-page="'+id+'">'+
        '<span class="harbor-brand" title="Codex Harbor"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="3"/><path d="M12 8v13M7 11h10M2 14q2 6 10 7 8-1 10-7m0 0-4 1M2 14l4 1"/></svg>Harbor</span>'+items+'</div>';
    return html.replace("</head>",()=>'<style nonce="'+key+'">'+style+'</style></head>')
        .replace(/<body[^>]*>/,m=>m+top+'<script nonce="'+key+'">('+setup+')('+JSON.stringify(id)+','+JSON.stringify(token)+')</script>');
}

function changesFor(version){
    const notes=fs.readFileSync(path.resolve(__dirname,"../CHANGELOG.md"),"utf8");
    return notes.split(/^## /m).find(s=>s.split(/\r?\n/,1)[0]===version)?.split("\n").slice(1).join("\n").trim()||"";
}
function createHarbor(vscode,context){
    const {window,commands,workspace,Uri}=vscode;
    const keep=(...ds)=>context.subscriptions.push(...ds);
    let panel,active,profiles,profileMode="pending",skillsMode="pending";
    const run=(...args)=>commands.executeCommand(...args);
    const report=()=>window.showErrorMessage("Codex Harbor · Не удалось выполнить действие. Проверьте раздел настроек и журнал расширений.");
    const button=(name,priority,icon,label,action=name)=>{
        const b=window.createStatusBarItem("codexHarbor."+name,vscode.StatusBarAlignment.Left,priority);
        b.text=icon;b.command="codexHarbor."+action;b.name=b.tooltip="Codex Harbor · "+label;
        b.accessibilityInformation={label:b.name,role:"button"};b.show();keep(b);return b;
    };
    button("open",13.08,"❬ $(home) Harbor","Открыть панель");
    const profilesButton=button("profiles",13.06,"$(account)","Аккаунты и лимиты");
    const skillsButton=button("skills",13.05,"$(library)","Навыки и DevSync");
    let skillsSummary,ownerMonitor,localOwner;
    button("devices",12.983,"$(server)","Компьютеры и диагностика");
    const updateButton=button("updates",12.979,"$(cloud-download) ❭","Проверить обновления");
    const config=()=>workspace.getConfiguration("codexHandoff");
    function refresh(){
        const model=updates.model();
        if(model.code==="installed"){
            ownerMonitor?.installed(model.target);
            require("./background").installed(model.target);
        }
        if(localOwner)model.owner=localOwner;
        const available=model.code==="available",installed=model.code==="installed";
        updateButton.text=(model.working?"$(sync~spin)":installed?"$(check)":available?"$(cloud-download) "+model.target:"$(cloud-download)")+" ❭";
        updateButton.tooltip="Codex Harbor · "+(available?"Обновить до "+model.target:installed?"Установлено "+model.target+" · Перезагрузите окно после работы":"Обновления · "+model.version);
        updateButton.accessibilityInformation={label:updateButton.tooltip,role:"button"};
        updateButton.color=available?new vscode.ThemeColor("list.highlightForeground"):undefined;
        if(active?.dashboard)void active.webview.postMessage({kind:"harbor",model,profileMode,skillsMode,skillsSummary,
            changes:changesFor(model.version),transfer:config().get("transferAt",80),archive:config().get("archiveAfterTransfer",true)});
    }
    const updates=require("./updates").createUpdates(vscode,context,refresh,()=>"ru");
    function page(id){
        if(!Object.hasOwn(tabs,id))throw Error("Unknown section");
        if(!panel){
            panel=window.createWebviewPanel("codexHarbor","Codex Harbor",vscode.ViewColumn.Active,{
                enableScripts:true,retainContextWhenHidden:true,
                localResourceRoots:[Uri.joinPath(context.extensionUri,"ui"),Uri.joinPath(context.extensionUri,"skills","ui")]
            });
            panel.iconPath=Uri.joinPath(context.extensionUri,"assets","harbor.png");
            panel.onDidDispose(()=>{panel=undefined;active?.dispose();});
            panel.webview.onDidReceiveMessage(event=>{
                if(!workspace.isTrusted||!active||!event||event.token!==active.token)return;
                if(typeof event.nav==="string"&&Object.hasOwn(tabs,event.nav))return void show(event.nav).catch(report);
                if(event.msg&&typeof event.msg==="object")active.receive.fire(event.msg);
            });
        }
        panel.reveal(panel.viewColumn);
        active?.dispose();
        const receive=new vscode.EventEmitter(),closed=new vscode.EventEmitter(),host=panel.webview;
        const item={id,receive,onDidDispose:closed.event,get visible(){return active===item&&panel?.visible;},
            reveal(){if(active===item)panel.reveal(panel.viewColumn);},
            dispose(){if(active!==item)return;active=undefined;closed.fire();closed.dispose();receive.dispose();},
            webview:{
                cspSource:host.cspSource,asWebviewUri:uri=>host.asWebviewUri(uri),
                onDidReceiveMessage:receive.event,
                postMessage:m=>active===item?host.postMessage(m):Promise.resolve(false),
                set html(html){if(active===item){item.token=nonce();host.html=decorate(html,id,item.token);}}
            }
        };
        active=item;
        if(id==="profiles")item.webview.html=baseDocument("Загрузка аккаунтов…");
        return item;
    }
    function baseDocument(content){
        const key=nonce();
        return '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'nonce-'+key+'\'; script-src \'nonce-'+key+'\'; base-uri \'none\'; form-action \'none\'"></head><body><main id="harbor-main">'+content+'</main></body></html>';
    }
    async function handle(id,m){
        if(m.action==="ready")return refresh();
        if(id==="updates"&&["checkRelease","installRelease","link","updateAuto"].includes(m.action))return updates.action(m);
        if(id==="home"){
            if(m.action==="transfer"&&threshold.includes(m.value))return config().update("transferAt",m.value,vscode.ConfigurationTarget.Global);
            if(m.action==="archive"&&typeof m.value==="boolean")return config().update("archiveAfterTransfer",m.value,vscode.ConfigurationTarget.Global);
            if(m.action==="settings")return run("workbench.action.openSettings","@ext:dsm2201.codex-handoff");
            if(m.action==="chats")return run("codexHandoff.desktop");
            if(m.action==="projects")return run("codexHandoff.projects");
        }
        if(id==="profiles"&&profileMode==="external"&&["switchAccount","showLimits"].includes(m.action))return run("codexAccountProfiles."+m.action);
        if(id==="skills"&&skillsMode==="external"&&m.action==="library")return run("shareCodexSkills.open");
        if(m.action==="legacy"&&["profiles","skills"].includes(id))return run("extension.open",id==="profiles"?profileId:skillsId);
    }
    async function show(id){
        if(!workspace.isTrusted||!Object.hasOwn(tabs,id))return;
        if(active?.id===id){active.reveal();refresh();return;}
        if(id==="setup")return run("codexHandoff.setup");
        if(id==="tasks")return run("codexHandoff.tasks");
        if(id==="devices")return run("codexHandoff.health");
        if(id==="skills"&&skillsMode==="internal")return run("shareCodexSkills.open");
        if(id==="profiles"&&profileMode==="internal")return run("codexAccountProfiles.accountsView.focus");
        const item=page(id);
        item.dashboard=true;
        item.webview.onDidReceiveMessage(m=>void handle(id,m).catch(report));
        item.webview.html=baseDocument(fs.readFileSync(path.join(__dirname,"../ui/harbor.html"),"utf8"));
        if(id==="updates"&&updates.model().code==="idle")void updates.action({action:"checkRelease"});
    }
    for(const id of ["open","profiles","skills","devices","updates"])
        keep(commands.registerCommand("codexHarbor."+id,()=>show(id==="open"?"home":id).catch(report)));
    keep(workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration("codexHandoff"))refresh();}),
        {dispose:()=>panel?.dispose()});
    const hub={page,show,updates,profilesButton,deactivate:()=>profiles?.deactivate(),
        skillsStatus(summary,attention){
            skillsSummary=summary;
            skillsButton.text=attention?"$(library) $(warning)":"$(library)";
            skillsButton.tooltip="Harbor · "+summary;
            skillsButton.accessibilityInformation={label:skillsButton.tooltip,role:"button"};
            skillsButton.color=attention?new vscode.ThemeColor("list.warningForeground"):undefined;
            refresh();
        },
        async start(){
            if(!workspace.isTrusted)return;
            require("./mobileProxy").activate(vscode,context);
            if(vscode.extensions.getExtension(skillsId))skillsMode="external";
            else try{
                require("../skills/extension").activate(moduleContext(vscode,context,"skills",hub));
                skillsMode="internal";
            }catch{skillsMode="error";}
            if(vscode.extensions.getExtension(profileId))profileMode="external";
            else try{
                const ctx=moduleContext(vscode,context,"profiles",hub,profileId);
                await seedProfiles(ctx);
                profiles=require("../profiles/dist/extension");
                profiles.activate(ctx,hub);
                profileMode="internal";
            }catch{
                profileMode="error";
                void window.showWarningMessage("Codex Harbor · Аккаунты приостановлены. Проверьте локальный реестр профилей и доступ к нему.");
            }
            if(process.platform==="win32"&&process.arch==="x64"&&profileMode!=="error"){
                const store=path.resolve(context.globalStorageUri.fsPath,"..",profileId);
                ownerMonitor=require("./ownerStatus").watch(workspace,store,updates.model().version,status=>{
                    localOwner=status;refresh();
                });
                keep(ownerMonitor,require("./windowUpdate").watch(vscode,context,updates,()=>ownerMonitor.profileFile()));
            }
            refresh();
        }};
    return hub;
}
module.exports={createHarbor,decorate,seedProfiles,moduleContext};
