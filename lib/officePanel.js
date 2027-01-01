"use strict";
const path=require("node:path"),fs=require("node:fs"),{randomBytes}=require("node:crypto");
const {Desk}=require("../desk/desk");
const {Office,OfficeError}=require("./office");
const {Catalog}=require("./deskCatalog");
const {journalDir}=require("./threadHistory");
const {load}=require("./model");

function controller(vscode,context,settings,hooks,dedicated){
    const root=context.globalStorageUri.fsPath;
    let panel,service,source,inboxSource,dead=false,reading=false;
    const valid=()=>!dead&&vscode.workspace.isTrusted&&hooks.active();
    function disposeService(){
        if(!service)return;
        service.dispose();
        source.close();
        for(const h of service.desk.hosts.values())h.bridge.disconnect();
        service=source=null;
    }
    function get(){
        if(!valid())throw Error("workspace");
        if(service){
            try{source.assertCurrent();service.guard(valid);}
            catch{disposeService();}
        }
        if(!service){
            source=new Catalog(root,settings);
            service=new Office(root,new Desk(source.devices),job=>{
                if(!valid()||panel?.visible)return;
                void vscode.window.showInformationMessage("Harbor · "+job.name+" · "+job.activity,"Поручения")
                    .then(v=>{if(v&&valid())open();});
            });
        }
        return service;
    }
    async function reveal(service,p){
        const role=service.storage.roles().find(r=>r.key===p.role);
        if(!role)throw Error("role");
        const t=await service.resolve(role,valid);
        if(t.id!==p.id)throw new OfficeError("Привязка чата обновилась. Проверьте специалиста.");
        await hooks.open(t);
        return {};
    }
    function open(){
        if(panel)return panel.reveal();
        const base=vscode.Uri.joinPath(context.extensionUri,"desk","public");
        const current=panel=vscode.window.createWebviewPanel("codexHandoff.office","Harbor · Оркестратор",
            vscode.ViewColumn.Active,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[base]});
        const w=current.webview,uri=file=>w.asWebviewUri(vscode.Uri.joinPath(base,file)).toString();
        const nonce=randomBytes(18).toString("base64");
        current.onDidDispose(()=>{if(panel===current)panel=null;});
        w.onDidReceiveMessage(async p=>{
            if(current!==panel||!valid()||!Number.isSafeInteger(p?.seq))return;
            const respond=body=>{if(current===panel&&valid())void w.postMessage({seq:p.seq,...body});};
            try{
                const office=get();
                const allowed=()=>current===panel&&valid()&&service===office;
                let data;
                if(p.op==="open")data=await reveal(office,p);
                else if(p.op==="knowledge"){
                    data=office.vault.status(p.summary!==true);
                    if(data.enabled&&data.visual&&data.path)data.animated=require("./knowledgeMap").pluginEnabled(data.path);
                }
                else if(["vaultCreate","vaultSettings","vaultReveal","vaultOpen","vaultRefresh","vaultMap","clearDialog"].includes(p.op)){
                    if(!current.visible)return;
                    data=await require("./knowledgeSetup").configure(vscode,office,p,allowed);
                }
                else if(p.op==="voiceConsent"){
                    const ok=current.active&&await vscode.window.showWarningMessage("Начать разговор с оркестратором?",{
                        modal:true,detail:"Распознавание и озвучка могут использовать сервисы устройства. Поручение потребуется подтвердить. При уходе со вкладки микрофон выключится."
                    },"Начать")==="Начать";
                    data={allowed:!!ok&&current.active};
                }
                else if(p.op==="connectGoogle"||p.op==="forgetGoogle"){
                    if(!current.visible)return;
                    data=await require("./googleSetup").configure(vscode,office,p.op,allowed);
                }else data=await office.handle(p,"desktop",allowed);
                if(allowed())respond({data});
            }catch(e){respond({error:e instanceof OfficeError?e.message:"Проверьте версию Harbor, связь с ПК и выбранный профиль."});}
        });
        w.html='<!doctype html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
            '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src '+w.cspSource+'; script-src &#39;nonce-'+nonce+'&#39;">'+
            '<link rel="stylesheet" href="'+uri("office.css")+'"></head><body><main id="harbor-office"></main>'+
            '<script nonce="'+nonce+'" src="'+uri("officeTalk.js")+'"></script>'+
            '<script nonce="'+nonce+'" src="'+uri("money.js")+'"></script>'+
            '<script nonce="'+nonce+'" src="'+uri("orbit.js")+'"></script>'+
            '<script nonce="'+nonce+'" src="'+uri("knowledge.js")+'"></script>'+
            '<script nonce="'+nonce+'" src="'+uri("dialogue.js")+'"></script>'+
            '<script nonce="'+nonce+'" src="'+uri("office.js")+'"></script></body></html>';
    }
    // Local routed inbox, consumed only by an already running trusted Desk.
    // Atomic claim avoids opening multiple tabs in simultaneous windows.
    async function inbox(){
        if(reading||!valid()||!dedicated)return;
        reading=true;
        let claim;
        try{
            try{inboxSource?.assertCurrent();}
            catch{inboxSource.close();inboxSource=null;}
            inboxSource??=new Catalog(root,settings);
            const spec=inboxSource.devices.find(s=>s.local);
            const profile=spec?.profile?.();
            if(!spec||spec.profile&&!profile)return;
            const dir=journalDir(process.env.LOCALAPPDATA,profile?.home);
            const pending=path.join(dir,"specialist-tabs");
            if(!fs.existsSync(pending))return;
            const name=fs.readdirSync(pending).find(n=>/^[a-f0-9-]{36}\.json$/.test(n));
            if(!name)return;
            const file=path.join(pending,name);
            if(!require("./skillRoutes").safeFile(file,16384))return;
            const own=file+"."+randomBytes(12).toString("hex");
            fs.renameSync(file,own);claim=own;
            const row=load(own,null);
            if(!row||!/^[a-f0-9-]{36}$/i.test(row.id)||typeof row.cwd!=="string"||
                !Number.isSafeInteger(row.at)||Math.abs(Date.now()-row.at)>20000)return;
            if(vscode.window.tabGroups.all.some(g=>g.tabs.some(a=>require("./deskLayout").tabId(a)===row.id)))return;
            if(valid()&&profile?.id===spec.profile?.()?.id)
                await hooks.open({host:spec.id,id:row.id,cwd:row.cwd,title:"Harbor"});
        }catch{/* Desktop is optional. No retries and no editor startup. */}
        finally{
            if(claim)try{fs.unlinkSync(claim);}catch{}
            reading=false;
        }
    }
    let nextSync=Date.now()+15000;
    const timer=setInterval(()=>{
        void inbox();
        if(valid()&&dedicated&&Date.now()>=nextSync){
            nextSync=Date.now()+60000;
            try{if(fs.existsSync(path.join(root,"office")))void get().vault.maintain();}catch{}
        }
        if(service)try{service.guard(valid);service.desk.sweep();}catch{disposeService();}
    },3000);
    timer.unref?.();
    return {open,dispose(){dead=true;clearInterval(timer);panel?.dispose();inboxSource?.close();disposeService();}};
}
module.exports={controller};
