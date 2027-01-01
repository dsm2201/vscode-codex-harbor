"use strict";
const path=require("node:path"),fs=require("node:fs"),os=require("node:os"),crypto=require("node:crypto");
const health=require("./health");
const {row,summarize,neutral}=health;
const {guide,copy}=require("./guide");
const {terminalOptions,recoverable}=require("./deviceLogin");

function recoveryTarget(s,key,results,roles={source:"Primary",target:"Backup"}) {
    if(!s.applied||!s.switcher||s.busy||s.targets.some(t=>t.waiting))return;
    const local=s.targets.filter(t=>t.local&&t.account?.enabled);
    const source=local.find(t=>t.key===key&&(t.active||t.interrupted)&&roles.source.trim()&&t.profile?.trim().toLowerCase()===roles.source.trim().toLowerCase());
    if(!source||!recoverable(row(source,results.get(key),false).issue))return;
    const options=local.filter(t=>roles.target.trim()&&t.profile?.trim().toLowerCase()===roles.target.trim().toLowerCase());
    if(options.length!==1||!options[0].account.id||!source.account.id||options[0].account.id===source.account.id)return;
    const target=options[0];
    if(!["ok","unchecked","cached","stale"].includes(row(target,results.get(target.key),false).issue))return;
    return {source,target};
}

function activateHealth(vscode,context,ext,settings,{snapshot,probe,loginOptions=terminalOptions}=health) {
    const {window,commands,workspace,env}=vscode;
    const roles=()=>({source:workspace.getConfiguration?.("codexAccountProfiles")?.get("recoverySource","Primary")??"Primary",target:workspace.getConfiguration?.("codexAccountProfiles")?.get("recoveryTarget","Backup")??"Backup"});
    const root=context.globalStorageUri.fsPath;
    const bar=window.createStatusBarItem("codexHandoff.health",vscode.StatusBarAlignment.Left,12);
    bar.name="Codex Harbor · Диагностика";
    bar.command="codexHandoff.health";
    const results=new Map(),pending=new Set();
    let panel,job,disposed=false,previous,actions=new Map(),auto=false,next=0,lastAlert="";
    const pref="codexHandoff.healthLanguage";
    let lang=context.globalState.get(pref)||(context.harbor?"ru":env.language?.toLowerCase().startsWith("ru")?"ru":"en");
    let about=false,login;
    const updates=context.harbor?.updates||require("./updates").createUpdates(vscode,context,()=>refresh(true),()=>lang);
    const storage=context.harbor&&require("./storagePanel").createStoragePanel(vscode,context,()=>panel,open);
    if(storage)context.subscriptions.push(storage);
    function send(data){if(panel)void panel.webview.postMessage(data).then(undefined,()=>{});}
    function snapshotNow(){
        try {return snapshot({root,ext:ext(),cli:settings.read()});}
        catch{return {name:os.hostname(),notices:["broken"],targets:[]};}
    }
    function refresh(force=false) {
        if(disposed)return;
        if(!workspace.isTrusted||process.platform!=="win32"||process.arch!=="x64"){bar.hide();return;}
        const s=snapshotNow();
        const c=copy(lang),now=Date.now();
        const ttl=1000*workspace.getConfiguration("codexAccountProfiles").get("cacheTtlSeconds",60);
        const rows=s.targets.map(t=>row(t,results.get(t.key),pending.has(t.key),now,ttl));
        for(const r of rows)if(r.local&&recoverable(r.issue)&&recoveryTarget(s,r.key,results,roles()))r.recovery=true;
        if(s.applied)health.availablePeers(rows,results);
        for(const k of results.keys())if(!rows.some(r=>r.key===k))results.delete(k);
        const summary=summarize(rows,s.notices);
        const warnings=summary.issues.length;
        const priority=rows.find(r=>!neutral.includes(r.issue)&&r.issue!=="ok");
        const queued=rows.find(r=>r.waiting);
        const stale=rows.some(r=>r.issue==="stale");
        const all=summary.total>0&&summary.total===summary.good&&s.applied;
        const icon=job?"sync~spin":warnings?"warning":queued?"watch":all?"check":stale?"history":"remote-explorer";
        bar.text="$("+icon+") Harbor"+(job?" …":warnings?" · "+warnings:all?" "+summary.good+"/"+summary.total:"")+(auto?" $(clock)":"");
        bar.tooltip=["Codex Harbor · "+c.status,
            ...s.notices.map(code=>[s.runtimeLabels?.[code]?.join(", "),guide(lang,code,{local:true}).title].filter(Boolean).join(" · ")),
            ...[priority,queued].filter(Boolean).map(r=>[r.local?s.name:null,r.profile,guide(lang,r.issue,r).title].filter(Boolean).join(" · ")),
            auto?c.auto:null,stale?guide(lang,"stale").title:null,
            job?c.checking:all?c.ready:c.checkHint].filter(Boolean).join("\n");
        bar.color=warnings?new vscode.ThemeColor("list.warningForeground"):undefined;
        if(!context.harbor)bar.show();
        const alert=priority?priority.key+"#"+priority.issue:"";
        if(!job){
            if(auto&&alert&&lastAlert!==alert&&!panel?.visible){
                const title=[priority.local?s.name:null,priority.profile,guide(lang,priority.issue,priority).title].filter(Boolean).join(" · ");
                void window.showWarningMessage("Codex Harbor · "+title,c.title).then(button=>{if(button===c.title&&!disposed)open();});
            }
            lastAlert=alert;
        }
        if(!panel)return;
        const notices=s.notices.map(issue=>({key:"notice-"+issue,local:true,issue}));
        const model={name:s.name,applied:s.applied,busy:s.busy,pinned:s.pinned,lang,rows,notices,summary,checking:!!job,login:login?.key,auto,about,release:updates.model()};
        if(workspace.isTrusted)model.services=require("./background").diagnostics(root);
        const serial=JSON.stringify(model);
        if(!force&&previous===serial)return;
        previous=serial;
        actions=new Map();
        for(const r of [...notices,...rows]){
            const g=guide(lang,r.issue,r);
            if(s.runtimeLabels?.[r.issue])g.title=s.runtimeLabels[r.issue].join(", ")+" · "+g.title;
            actions.set(r.key,{...g,recovery:r.recovery,target:g.device||(r.local?s.name:r.profile),profile:r.local?r.profile:r.loginLabel});
            r.guide=g;
            r.warn=!neutral.includes(r.issue)&&r.issue!=="ok";
        }
        send({kind:"render",...model,strings:c});
    }
    async function check(key,background=false){
        if(job||login||disposed||!workspace.isTrusted)return;
        const snapshot=snapshotNow();
        const queue=snapshot.targets.filter(t=>(!key||t.key===key)&&(!background||t.local||snapshot.applied));
        if(!key)next=Date.now()+300000;
        if(!queue.length)return refresh(true);
        const controller=new AbortController();
        job=controller;
        for(const t of queue)pending.add(t.key);
        refresh();
        try {
            const worker=async localQueue=>{
                while(localQueue.length&&!controller.signal.aborted){
                    const t=localQueue.shift();
                    const r=await probe(t,root,controller.signal);
                    if(!controller.signal.aborted)results.set(t.key,r);
                    pending.delete(t.key);refresh();
                }
            };
            // Only one local profile at a time. Never launch competing sign-ins.
            const remote=queue.filter(t=>!t.local);
            await Promise.all([worker(queue.filter(t=>t.local)),worker(remote),worker(remote)]);
        }finally{job=undefined;pending.clear();if(!key)next=Date.now()+300000;refresh(true);}
    }
    async function startDeviceLogin(key,desk){
        const t=copy(lang);
        const note=desk?desk.note:text=>send({kind:"note",text});
        const visible=()=>desk?desk.current():panel?.visible&&!about;
        if(!visible()||!workspace.isTrusted||disposed)return;
        if(login){if(login.key===key)login.terminal.show();else note(t.verifyFirst);return;}
        if(job)return note(t.verifyFirst);
        const eligible=()=>{
            const s=snapshotNow();
            const target=s.targets.find(r=>r.local&&r.account&&r.key===key&&(r.signInOn||desk));
            if(desk&&(!s.applied||s.busy||s.targets.some(r=>r.waiting)||!desk.matches(target)))return;
            if(!target||target.waiting||(s.busy&&target.active)||!recoverable(results.get(key)?.issue))return;
            return target.signInOn?target:{...target,signInOn:"устройстве с вашим аккаунтом ChatGPT"};
        };
        if(desk){
            await check(key);
            if(!visible()||disposed||!workspace.isTrusted||job||login)return;
            if(results.get(key)?.ok)return desk.verified();
        }
        const target=eligible();
        if(!target)return note(t.verifyFirst);
        const message=[t.deviceLogin,target.profile,t.browser+" "+target.signInOn].join(" · ");
        const choice=await window.showInformationMessage(message,{modal:true,detail:t.deviceInfo},t.deviceLogin);
        if(choice!==t.deviceLogin||disposed||job||login||!workspace.isTrusted)return;
        // A different window may already have restored the account.
        const old=results.get(key);
        await check(key);
        if(disposed||job||login||!workspace.isTrusted||!visible()||old===results.get(key))return;
        if(results.get(key)?.ok)return desk?desk.verified():note(t.verified);
        const current=eligible();
        if(!current||current.signInOn!==target.signInOn||current.profile!==target.profile)return note(t.verifyFirst);
        let terminal;
        try{terminal=window.createTerminal(loginOptions(current,ext()));}
        catch{return note(t.deviceFailed);}
        login={key,terminal};
        const closed=window.onDidCloseTerminal(async ended=>{
            if(ended!==terminal)return;
            closed.dispose();login=undefined;
            if(disposed||!workspace.isTrusted)return;
            refresh(true);
            const previous=results.get(key);
            await check(key);
            const result=results.get(key);
            if(!disposed&&workspace.isTrusted){
                if(result!==previous&&result?.ok&&result.login&&result.catalog&&result.usage){
                    if(desk){if(visible())await desk.verified();}
                    else void window.showInformationMessage(target.profile+" · "+t.verified);
                }
                else note(t.verifyFirst);
            }
        });
        context.subscriptions.push(closed,terminal);
        refresh(true);terminal.show();
    }
    async function handle(m){
        if(!m||!workspace.isTrusted||disposed)return;
        const note=text=>send({kind:"note",text});
        const text=copy(lang);
        try{
            if(m.action==="storage"&&storage)return storage.handle(m);
            if(m.action==="start"){storage?.ready();return refresh(true);}
            if(m.action==="showLogin"&&login){login.terminal.show();return;}
            if(m.action==="lang"&&["ru","en"].includes(m.lang)){
                lang=m.lang;setTitle();refresh(true);await context.globalState.update(pref,lang);return;
            }
            if(m.action==="about"&&context.harbor)return context.harbor.show("updates");
            if(m.action==="about"||m.action==="diagnostics"){about=m.action==="about";setTitle();refresh(true);return;}
            if(about&&["updateAuto","checkRelease","installRelease","link"].includes(m.action))return await updates.action(m);
            if(login)return;
            if(m.action==="auto"){
                auto=m.enabled===true;
                next=Date.now()+300000;refresh(true);
                if(auto&&!job)await check(null,true);
                return;
            }
            if(m.action==="cancel"){auto=false;job?.abort();return;}
            if(m.action==="all")return await check();
            if(m.action==="wizard")return await commands.executeCommand("codexHandoff.setup");
            if(m.action==="signInDevice"&&!job&&!about&&panel?.visible&&actions.has(m.key)){
                const state=snapshotNow();
                const t=state.targets.find(t=>t.local&&t.account&&t.key===m.key);
                if(!t)return;
                const items=[{key:null,label:state.name,description:text.here},
                    ...state.targets.filter(r=>!r.local).map(r=>({key:r.key,label:r.profile}))];
                const chosen=await window.showQuickPick(items,{title:t.profile+" · "+text.signInWhere,placeHolder:text.signInHint});
                if(!chosen||disposed||job||login||!workspace.isTrusted)return;
                health.setSignInDevice(root,snapshotNow(),t.key,chosen.key);
                refresh(true);note(text.signInSaved);return;
            }
            if((m.action==="pin"||m.action==="unpin")&&!job&&!about&&panel?.visible){
                const reset=m.action==="unpin";
                const state=snapshotNow();
                const t=state.targets.find(t=>t.local&&t.account&&t.key===m.key);
                if(reset?!state.pinned:!t||!actions.has(m.key))return;
                const button=reset?text.unpin:text.pin;
                const message=reset?text.unpinPrompt:text.pinPrompt+" "+t.profile;
                if(await window.showInformationMessage(message,{modal:true,detail:text.pinInfo},button)!==button)return;
                if(disposed||job||login||!workspace.isTrusted)return;
                const latest=snapshotNow();
                if(latest.pinned!==state.pinned||latest.targets.find(r=>r.inbound)?.key!==state.targets.find(r=>r.inbound)?.key)return note(text.pinFailed);
                try{health.chooseInbound(root,latest,reset?null:m.key,results.get(m.key));}
                catch{return note(text.pinFailed);}
                refresh(true);note(text.pinSaved);return;
            }
            const a=actions.get(m.key);
            if(!a)return;
            if(m.action==="continueDsm"&&a.recovery&&panel?.visible&&!about&&!job){
                const pair=recoveryTarget(snapshotNow(),m.key,results,roles());
                if(!pair)return refresh(true);
                // Use only IDs re-resolved by the host. The switcher confirms in a native modal.
                const command="codexAccountProfiles.continueWithDsm";
                if(!(await commands.getCommands(true)).includes(command))return note(text.switcherUpdate);
                const latest=recoveryTarget(snapshotNow(),m.key,results,roles());
                if(!workspace.isTrusted||disposed||job||login||about||!panel?.visible||
                    latest?.source.account.id!==pair.source.account.id||latest?.target.account.id!==pair.target.account.id)return;
                await commands.executeCommand(command,pair.source.account.id,pair.target.account.id);
                return refresh(true);
            }
            if(m.action==="retry")return await check(m.key);
            if(m.action==="copy"){
                const lines=[[a.target,a.profile,a.title].filter(Boolean).join(" · "),...a.steps.map((s,i)=>(i+1)+". "+s)];
                await env.clipboard.writeText(lines.join("\n"));note(text.copied);return;
            }
            if(m.action!=="repair"||!a.action||job)return;
            if(a.action==="deviceLogin")return await startDeviceLogin(m.key);
            // Do not accept command IDs, shell commands or profile paths from the webview.
            const id={wizard:"codexHandoff.setup",auth:"codexAccountProfiles.reauthenticateAccount",
                profiles:"codexAccountProfiles.accountsView.focus",limits:"codexAccountProfiles.showLimits",
                open:"chatgpt.openSidebar",install:"extension.open"}[a.action];
            if(!id)return;
            if(a.action==="auth"){
                const t=snapshotNow().targets.find(t=>t.local&&t.account&&t.key===m.key);
                if(!t||t.signInOn)return refresh(true);
                note(text.reminder);
            }
            await commands.executeCommand(id,...(a.action==="install"?["openai.chatgpt"]:[]));
        }catch{note(text.closed);}
    }
    function setTitle(){panel.title="Codex Harbor · "+(about?(lang==="ru"?"О программе":"About"):copy(lang).title);}
    function open(showAbout=false){
        if(!workspace.isTrusted||process.platform!=="win32"||process.arch!=="x64")return;
        if(showAbout===true&&context.harbor)return context.harbor.show("updates");
        about=showAbout===true;
        if(panel){panel.reveal();setTitle();refresh(true);return;}
        const ui=path.join(context.extensionPath,"ui");
        panel=context.harbor?.page("devices")||window.createWebviewPanel("codexHandoff.health","Codex Harbor · "+copy(lang).title,vscode.ViewColumn.Active,
            {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.file(ui)]});
        setTitle();
        const view=panel.webview;
        const resource=name=>view.asWebviewUri(vscode.Uri.file(path.join(ui,name))).toString();
        panel.onDidDispose(()=>{storage?.reset();if(!auto)job?.abort();panel=undefined;previous=undefined;actions.clear();});
        view.onDidReceiveMessage(handle);
        view.html=fs.readFileSync(path.join(ui,"health.html"),"utf8")
            .replaceAll("@nonce@",crypto.randomBytes(18).toString("base64")).replaceAll("@origin@",view.cspSource)
            .replace("@css@",resource("health.css")).replace("@js@",resource("health.js"))
            .replace("@storage@",resource("health.storage.js"));
    }
    const timer=setInterval(()=>{
        refresh();
        if(auto&&!disposed&&!job&&!login&&Date.now()>=next)void check(null,true).catch(()=>{auto=false;refresh(true);});
    },6000);
    context.subscriptions.push(bar,commands.registerCommand("codexHandoff.health",open),
        commands.registerCommand("codexHandoff.about",()=>open(true)),
        workspace.onDidChangeConfiguration(e=>{if(e.affectsConfiguration("chatgpt.cliExecutable"))refresh(true);}),
        {dispose(){disposed=true;clearInterval(timer);job?.abort();panel?.dispose();}});
    refresh();
    return {
        async signIn(profile,desk){
            if(!profile||!workspace.isTrusted||disposed||!desk.current())return;
            const matches=t=>t?.local&&t.account?.enabled&&t.account.id===profile.id&&
                t.account.codexHome===profile.home&&t.account.email?.trim().toLowerCase()===profile.email;
            const state=snapshotNow(),targets=state.targets.filter(matches);
            if(!state.applied||targets.length!==1||state.busy||state.targets.some(t=>t.waiting))
                return desk.note("Дождитесь окончания задачи или смены профиля и обновите список.");
            return startDeviceLogin(targets[0].key,{...desk,matches});
        }
    };
}
module.exports={activateHealth,recoveryTarget};
