"use strict";
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const {samePath}=require("./windows");
const {Catalog,selectItems}=require("./deskCatalog");
const {describe,getChoice,setChoice,observed,markDesk}=require("./deskStatus");
const {monitor}=require("./sessionPanel");
const {actionPanel}=require("./actionPanel");
const {NAME,TYPE,workspace,groupCommands,tabId,normalized,choose}=require("./deskLayout");
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const cmd="codexHandoff.";
const pin=t=>({host:t.host,id:t.id});
const modes={columns:"Колонки",panels:"Панели"};
const clean=s=>String(s||"").replaceAll("$(","（");

function activateDesk(vscode,context,settings,health){
    const {window,commands}=vscode;
    const run=(...args)=>commands.executeCommand(...args);
    const root=context.globalStorageUri.fsPath;
    const file=path.join(root,NAME);
    const dedicated=samePath(file,vscode.workspace.workspaceFile?.fsPath);
    const state=context.workspaceState;
    const get=(key,def)=>state.get("desk."+key,def);
    const save=(key,v)=>state.update("desk."+key,v);
    const add=(...things)=>context.subscriptions.push(...things);
    const report=e=>window.showErrorMessage("Codex Harbor · "+(e.message||"Не удалось открыть выбранный чат."));
    const bind=(name,fn)=>add(commands.registerCommand(cmd+name,async(...args)=>{
        if(!vscode.workspace.isTrusted)return;
        try{return await fn(...args);}catch(e){report(e);}
    }));
    const button=(name,priority,label,tooltip,action)=>{
        const b=window.createStatusBarItem(cmd+name,vscode.StatusBarAlignment.Left,priority);
        b.name="Codex Harbor · "+tooltip;b.command=cmd+action;b.text=label;b.tooltip=tooltip;
        add(b);b.show();return b;
    };
    const desk=button("deskWindow",13,dedicated?"$(comment-discussion)":"$(layout)",dedicated?"Чаты этого компьютера":"Открыть Codex Harbor в новом окне VS Code","desktop");
    bind("desktop",async()=>{
        if(dedicated)return showPicker(true);
        if(!vscode.extensions.getExtension("openai.chatgpt"))throw Error("Установи расширение Codex от OpenAI.");
        fs.mkdirSync(path.join(root,"Desk"),{recursive:true});
        if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify(workspace(),null,2),{flag:"wx"});
        return run("vscode.openFolder",vscode.Uri.file(file),{forceNewWindow:true});
    });
    bind("windows",()=>require("./windowDock").launch());
    const taskHooks={
        active:()=>!dedicated||!disposed,
        async open(t){
            if(!dedicated){
                const source=new Catalog(root,settings);
                try{
                    await source.verify([t]);
                    if(!vscode.workspace.isTrusted)return;
                    const uri=vscode.Uri.from({scheme:"openai-codex",authority:"route",path:"/local/"+t.id});
                    return await run("vscode.openWith",uri,TYPE,{preview:false});
                }finally{source.close();}
            }
            if(opening||changing||disposed)return;
            if(!catalog)await discover();
            const h=rows.find(h=>h.id===t.host);
            if(!h||rows.some(other=>other!==h&&other.data.some(x=>x.id===t.id)))throw Error("changed");
            await catalog.verify([t]);
            if(!item(t.id))h.data.push(t);
            await showTab(t,Math.min(2,window.tabGroups.activeTabGroup.viewColumn-1));
            await capture();
        },
        async completed(results){
            if(dedicated&&disposed)return;
            const archived=results.filter(r=>r.archived);
            const tabs=window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>!t.isDirty&&!t.isPinned&&archived.some(r=>r.source===tabId(t)));
            if(tabs.length)await window.tabGroups.close(tabs,true);
            if(!dedicated)return;
            pins=pins.map(t=>{
                const r=archived.find(r=>r.source===t.id);
                return r?pin(r.chat):t;
            });
            await save("pins",pins);
            if(catalog)await discover(!!home);
        }
    };
    const tasks=require("./taskBoard").boardController(vscode,context,settings,taskHooks);
    bind("tasks",()=>tasks());
    const office=require("./officePanel").controller(vscode,context,settings,taskHooks,dedicated);
    bind("office",office.open);
    add(office);
    bind("migrate",uri=>tasks(tabId({input:{uri}})||tabId(window.tabGroups.activeTabGroup.activeTab)));
    if(!dedicated){
        button("projectsButton",12.99,"$(repo)","Проекты и копии","projects");
        bind("projects",require("./projects").projects(vscode,context,{report}));
        return;
    }
    const threshold=vscode.workspace.getConfiguration("codexHandoff").get("transferAt",80);
    const desktopOnly=vscode.workspace.isTrusted&&markDesk(root,threshold);
    if(desktopOnly)add(desktopOnly);
    void run("setContext","codexHandoff.inDesk",true);
    let picker,catalog,home,disposed=false,opening=false,changing=false,timer,sequence=0;
    let mode=get("mode","columns")==="panels"?"panels":"columns";
    let rows=[],pins=get("pins",[]),lastDigest="",lastOpened=0;
    const all=()=>window.tabGroups.all.slice().sort((a,b)=>a.viewColumn-b.viewColumn);
    const group=i=>all().find(g=>g.viewColumn===i+1);
    const idAt=i=>tabId(group(i)?.activeTab);
    const deviceOf=t=>rows.find(h=>h.id===t?.host);
    const item=id=>id&&rows.flatMap(h=>h.data).find(t=>t.id===id);
    const focus=i=>run(groupCommands[i]);
    const switches=groupCommands.map((_,i)=>button("device"+i,12.9-i*.1,"","","focus"+(i+1)));
    const columns=button("columnsButton",12.5,"$(split-horizontal) Колонки","Три соседние колонки","columns");
    const panels=button("panelsButton",12.4,"$(layout-sidebar-right) Панели","Одна большая панель и две справа","panels");
    const large=button("focusButton",12.3,"$(screen-full) Фокус","Развернуть или вернуть активный чат · Ctrl+Alt+Enter","maximize");
    const change=button("pickButton",12.2,"$(list-selection) Выбрать","Выбрать другой чат для этой колонки","pick");
    const account=button("profileButton",12.95,"$(account)","Аккаунт, модель и лимиты этого чата","chatAccount");
    const column=h=>groupCommands.findIndex((_,i)=>{
        const id=idAt(i);
        return id&&plus.editor(id)?.host===h.id;
    });
    const sessions=monitor(vscode,button("sessionButton",12.98,"$(pulse) ПК","Состояние компьютеров","sessions"),{
        column,report,
        liveSession:h=>catalog&&observed(catalog.dir,h.id)?.session,
        select:h=>column(h)>=0?focus(column(h)):showPicker(),
        changed(h,value){
            send({type:"sessions",id:h.id,value});
            refresh();
        }
    });
    add(sessions);
    bind("sessions",sessions.show);
    button("projectsButton",12.99,"$(repo)","Проекты · Новый чат, папка проекта, копии и проверки","projects");
    bind("projects",require("./projects").projects(vscode,context,{
        state:()=>({catalog,rows,sessions}),report,
        async project(mode){
            if(!catalog||mode==="bind"&&!item(idAt(window.tabGroups.activeTabGroup.viewColumn-1)))await discover();
            const source=catalog,i=window.tabGroups.activeTabGroup.viewColumn-1;
            const id=idAt(i),active=item(id);
            await require("./projectPicker").chooseProject(vscode,{
                catalog:source,rows,active,refresh,
                current:()=>source===catalog&&!disposed&&!opening&&!changing&&
                    window.tabGroups.activeTabGroup.viewColumn===i+1&&idAt(i)===id&&(!active||active===item(id)),
                async open(t){
                    await showTab(t,Math.min(2,i));
                    await capture();
                }
            },mode);
        },
        async open(host,id,cwd){
            if(!catalog||disposed||opening||changing)return;
            const h=rows.find(h=>h.id===host);
            if(!h)throw Error("Компьютер сейчас не настроен.");
            const t=h.data.find(t=>t.id===id)||{host,id,cwd,title:"Продолжить проект",project:path.basename(cwd)};
            await catalog.verify([t]);
            if(!item(id))h.data.push(t);
            await showTab(t,Math.min(2,window.tabGroups.activeTabGroup.viewColumn-1));
            await capture();
        }
    }));
    const actions=actionPanel(vscode,button("actionButton",13.03,"$(bell)","Чаты, которые ждут ответа","attention"),{
        state:()=>({dir:catalog?.dir,hosts:rows,tabs:all().flatMap(g=>g.tabs)}),refresh,report,
        async open(id){
            const g=all().find(group=>group.tabs.some(tab=>tabId(tab)===id));
            const tab=g?.tabs.find(tab=>tabId(tab)===id);
            if(!tab||disposed||!vscode.workspace.isTrusted)return;
            if(tab===g.activeTab&&groupCommands[g.viewColumn-1])return focus(g.viewColumn-1);
            return run("vscode.openWith",tab.input.uri,TYPE,{viewColumn:g.viewColumn,preserveFocus:false,preview:false});
        }
    });
    add(actions);
    bind("attention",actions.choose);
    const follow=require("./columnTransfer").columnTransfer(vscode,{state:()=>({catalog,rows,disposed,picker:picker?.visible,opening,changing}),
        all,idAt,get,item,deviceOf,save,capture,refresh,connected:t=>plus.connected(t),
        async archived(h,key,target){
            h.data=h.data.filter(t=>t.id!==key);
            const replace=list=>list.map(p=>p.host===h.id&&p.id===key?pin(target):p);
            const multi=get("multiPins",[]);
            const pending=[];
            if(pins.some(p=>p.host===h.id&&p.id===key)){
                pins=replace(pins);
                pending.push(save("pins",pins));
            }
            if(multi.some(p=>p.host===h.id&&p.id===key))pending.push(save("multiPins",replace(multi)));
            updateView();
            await Promise.all(pending);
        }});
    const plus=require("./deskPlus").deskPlus(vscode,context,{state:()=>({catalog,rows}),button,bind,refresh,report,sessions,follow,threshold,tasks});
    const infoOf=h=>h&&catalog&&(observed(catalog.dir,h.id)||h.info);
    const modelOf=t=>{
        if(!t||!catalog)return;
        try{return getChoice(catalog.dir,t.host,t.id);}catch{return null;}
    };
    const autoModes=require("./modelPolicy").modes;
    const shortModel=c=>c?.auto?"Авто · "+autoModes[c.auto].label:c?c.model+" · "+c.effort:"Модель из поля Codex";
    function details(h,t,s,c){
        const time=s?.at?new Date(s.at).toLocaleTimeString("ru-RU"):"—";
        const connection=h.local?"Этот компьютер, профиль выбран для окна":"SSH, профиль задаётся на удалённом ПК";
        const v=sessions.view(h);
        return [h.name+" · "+connection+(desktopOnly?" · Только обычный рабочий стол":""),v.summary,v.detail,
            describe(s),shortModel(c),t.title,t.cwd,
            "Аккаунт проверен в "+time+" · Нажми на аккаунт для выбора модели",
            "Шестерёнка Codex относится ко всему окну VS Code."].join("\n");
    }
    function refresh(){
        const active=window.tabGroups.activeTabGroup.viewColumn;
        desk.text=opening?"$(sync~spin)":"$(comment-discussion)";
        let visible=false;
        for(const [i,b] of switches.entries()){
            const t=plus.editor(idAt(i)),h=deviceOf(t);
            if(!h){b.hide();continue;}
            const verified=catalog&&observed(catalog.dir,h.id),c=modelOf(t);
            const v=sessions.view(h);
            const action=actions.forChat(t.id);
            b.text=(active===i+1?"$(chevron-right) ":"")+(action?"$(bell) ":plus.label(t))+"$("+v.icon+") "+clean(h.name)+(verified?" · "+clean(verified.label):" · …");
            b.color=sessions.color(v.tone);
            const attention=action?action.detail+"\n":"";
            b.accessibilityInformation={label:attention+h.name+" · "+v.label+" · Колонка "+(i+1)};
            b.tooltip=attention+plus.detail(t)+"\n"+details(h,t,verified,c)+"\nAlt+"+(i+1);
            if(active===i+1){
                visible=true;
                account.text="$(person) "+clean([verified?.label?.slice(0,14)||"…",verified?.windows?.length?verified.windows[0].remaining+"%":null].filter(Boolean).join(" · "));
                account.tooltip=details(h,t,verified,c);
                account.show();
            }
            b.show();
        }
        if(!visible)account.hide();
        const chat=idAt(active-1);
        plus.show(plus.editor(chat),chat);
        const enabled=all().length>1&&all().some(g=>tabId(g.activeTab))&&!opening;
        for(const b of [columns,large,change])enabled?b.show():b.hide();
        if(enabled&&all().length===3)panels.show();else panels.hide();
        panels.text="$(layout-sidebar-right) Панели"+(mode==="panels"?" $(check)":"");
        columns.text="$(split-horizontal) Колонки"+(mode==="columns"&&all().length>1?" $(check)":"");
    }
    function canSave(){
        return !disposed&&!picker?.visible&&!opening&&!changing&&pins.length>0&&all().length===pins.length;
    }
    async function capture(){
        if(!canSave())return;
        const chosen=all().map(g=>plus.editor(tabId(g.activeTab)));
        if(chosen.some(t=>!t)||new Set(chosen.map(t=>t.id)).size!==chosen.length)return;
        const snap=normalized(await run("vscode.getEditorLayout"));
        if(!canSave()||snap?.count!==chosen.length||chosen.some((t,i)=>idAt(i)!==t.id||plus.editor(t.id)?.host!==t.host))return;
        const next=chosen.map(pin);
        const digest=JSON.stringify([mode,next,snap.layout]);
        if(digest===lastDigest)return;
        lastDigest=digest;
        pins=next;
        await Promise.all([save("pins",pins),save(mode,snap.layout)]);
    }
    async function layout(m,reset=false){
        if(!modes[m]||opening||changing)return;
        const count=all().length;
        if(!count||count>3||picker)return;
        if(m==="panels"&&count!==3)return;
        if(m==="columns"&&count===1){
            const saved=pins.length>1?pins:get("multiPins",[]);
            if(!catalog||saved.length<2)return showPicker();
            try{selectItems(rows,saved);}catch{return showPicker();}
            return openSet(saved,"columns");
        }
        await capture();
        changing=true;
        try{
            await run("vscode.setEditorLayout",choose(reset?null:get(m),m,count));
            mode=m;await save("mode",m);
        }finally{changing=false;refresh();}
    }
    for(const m of Object.keys(modes))bind(m,()=>layout(m));
    bind("deskReset",()=>layout(mode,true));
    bind("maximize",async()=>{
        if(opening||picker||all().length<2)return;
        await run("workbench.action.toggleMaximizeEditorGroup");
    });
    for(const [i] of groupCommands.entries())bind("focus"+(i+1),()=>group(i)&&focus(i));
    async function showTab(t,i,direct){
        const open=all().find(g=>g.tabs.some(a=>tabId(a)===t.id));
        const official=vscode.extensions.getExtension("openai.chatgpt");
        if(!official)throw Error("В этом профиле нет расширения Codex от OpenAI.");
        if(!official.isActive)await official.activate();
        if(!open&&!direct){
            // Stagger the heaviest part of three native webview cold starts.
            const remaining=2200-(Date.now()-lastOpened);
            if(remaining>0)await pause(remaining);
        }
        if(disposed||!vscode.workspace.isTrusted||direct&&!direct())return false;
        const uri=vscode.Uri.from({scheme:"openai-codex",authority:"route",path:"/local/"+t.id});
        await run("vscode.openWith",uri,TYPE,{viewColumn:open?.viewColumn||i+1,preserveFocus:false,preview:false});
        lastOpened=Date.now();
        for(let k=0;k<50&&!all().some(g=>tabId(g.activeTab)===t.id);k++)await pause(100);
        if(!all().some(g=>tabId(g.activeTab)===t.id))throw Error("Codex не открыл этот диалог. Проверь версию расширения.");
        return true;
    }
    function send(message){
        if(picker)void picker.webview.postMessage(message);
    }
    async function openSet(selection,m,place){
        if(disposed||opening||!catalog)return;
        const selected=selectItems(rows,selection);
        const tabs=all().flatMap(g=>g.tabs);
        if(tabs.some(t=>!t.input?.viewType?.endsWith(cmd+"deskPicker")&&!tabId(t))&&all().length>selected.length)
            throw Error("Сначала перенеси открытые файлы в другую группу или выбери больше чатов.");
        opening=true;refresh();send({type:"busy"});
        try{
            await catalog.verify(selected);
            if(disposed)return;
            mode=m==="panels"&&selected.length===3?"panels":"columns";
            if(picker){
                picker.dispose();
                await pause(80);
            }
            // The desktop owns this workspace, never the source-code window.
            // Preserve previously open chats and their drafts as background tabs.
            const already=all().some(g=>g.tabs.some(t=>tabId(t)));
            await run("vscode.setEditorLayout",choose(place?.layout||get(mode),mode,selected.length));
            await window.withProgress({location:vscode.ProgressLocation.Window,title:"Codex Harbor"},async progress=>{
                for(const [i,t] of selected.entries()){
                    if(disposed)return;
                    progress.report({message:(i+1)+"/"+selected.length+" · "+deviceOf(t).name});
                    await showTab(t,i);
                    if(already&&idAt(i)!==t.id){
                        await run("moveActiveEditor",{to:"position",by:"group",value:i+1});
                    }
                }
            });
            if(disposed)return;
            const confirmed=selected.every((t,i)=>idAt(i)===t.id);
            if(!confirmed)throw Error("Проверь порядок вкладок. Перетащи нужный чат за заголовок.");
            pins=selected.map(pin);
            await Promise.all([save("mode",mode),save("pins",pins)]);
            await focus(place?.active>=0&&place.active<selected.length?place.active:0);
        }finally{opening=false;refresh();send({type:"ready"});}
    }
    function handleError(e){
        if(disposed)return;
        if(picker)send({type:"error",message:e.message});
        else report(e);
    }
    function updateView(){
        if(home){home.render();refresh();return;}
        const data=rows.map(h=>({id:h.id,name:h.name,local:h.local,data:h.data,next:!!h.next,error:h.error,
            loading:h.loading,account:h.info?describe(infoOf(h)):"",session:sessions.view(h)}));
        send({type:"catalog",hosts:data,pins,mode});
        refresh();
    }
    async function fetchHost(record,more=false){
        if(record.loading||!catalog)return;
        const seq=sequence;
        record.loading=true;record.error="";
        updateView();
        try{
            const r=await catalog.list(record.spec,more?record.next:null,pins);
            if(seq!==sequence||disposed)return;
            const merged=[...(more?record.data:[]),...r.data];
            if(r.info)record.info=r.info;
            record.data=require("./threadHistory").organize(merged);record.next=r.next;
        }catch(e){if(seq===sequence)record.error=e.message;}
        finally{record.loading=false;if(seq===sequence)updateView();}
    }
    async function discover(localOnly=false){
        const seq=++sequence;
        sessions.stop();
        catalog?.close();
        catalog=null;rows=[];
        catalog=new Catalog(root,settings);
        plus.restoreMobile();
        rows=catalog.devices.map(spec=>({spec,id:spec.id,name:spec.name,local:spec.local,data:[],loading:false}));
        sessions.start(catalog,rows);
        if(localOnly)return home.load();
        await Promise.all(rows.map(h=>fetchHost(h)));
        if(seq!==sequence||disposed)return;
        updateView();
    }
    async function showPicker(localOnly=false,reload=false){
        if(opening||changing||disposed||!vscode.workspace.isTrusted)return;
        if(picker&&!!home===localOnly){
            picker.reveal();
            if(reload||localOnly)await discover(localOnly);
            return;
        }
        picker?.dispose();
        const zoom=!localOnly&&all().length>1&&!!normalized(await run("vscode.getEditorLayout"));
        if(zoom)await run("workbench.action.toggleMaximizeEditorGroup");
        const assetDir=vscode.Uri.file(path.join(context.extensionPath,"ui"));
        const panel=window.createWebviewPanel(cmd+"deskPicker",localOnly?"Чаты":"Все компьютеры",vscode.ViewColumn.Active,
            {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[assetDir]});
        picker=panel;
        home=localOnly?require("./deskHome").createHome({
            panel,health,send,refresh,showTab,
            state:()=>({catalog,h:rows.find(r=>r.local),column:window.tabGroups.activeTabGroup.viewColumn,
                live:!disposed&&panel===picker&&vscode.workspace.isTrusted}),
            lock:value=>{opening=value;refresh();},
            office:()=>run(cmd+"office"),
            reload:()=>discover(true),all:()=>showPicker(),projects:()=>run(cmd+"projects"),tasks:()=>run(cmd+"tasks"),
            async selected(t){
                if(picker!==panel||disposed)return;
                panel.dispose();
                if(all().length===1){
                    if(pins.length>1)await save("multiPins",pins);
                    pins=[pin(t)];await save("pins",pins);
                }
            }
        }):undefined;
        panel.iconPath=new vscode.ThemeIcon(localOnly?"comment-discussion":"layout");
        panel.onDidDispose(async()=>{
            if(picker===panel){picker=undefined;home=undefined;}
            if(zoom&&!disposed&&!opening&&!normalized(await run("vscode.getEditorLayout")))
                await run("workbench.action.toggleMaximizeEditorGroup");
            refresh();
        });
        const asset=f=>panel.webview.asWebviewUri(vscode.Uri.joinPath(assetDir,f)).toString();
        const nonce=crypto.randomBytes(18).toString("base64");
        panel.webview.onDidReceiveMessage(async m=>{
            if(panel!==picker||!vscode.workspace.isTrusted||opening||changing||!m)return;
            try{
                if(localOnly)return await home.handle(m);
                if(m.type==="ready"){
                    if(!catalog)await discover();
                    else updateView();
                }else if(m.type==="refresh")await discover();
                else if(m.type==="more"){
                    const host=rows.find(h=>h.id===m.host);
                    if(host?.next)await fetchHost(host,true);
                }else if(m.type==="setup")await run(cmd+"setup");
                else if(m.type==="open")await openSet(m.items,m.mode);
            }catch(e){if(panel===picker)handleError(e);}
        });
        const base=localOnly?"desk.home":"desk";
        panel.webview.html=fs.readFileSync(path.join(context.extensionPath,"ui",base+".html"),"utf8")
            .replaceAll("@nonce@",nonce).replaceAll("@origin@",panel.webview.cspSource)
            .replace("@css@",asset(base+".css")).replace("@js@",asset(base+".js"));
    }
    bind("files",async()=>{
        const current=()=>plus.editor(tabId(window.tabGroups.activeTabGroup.activeTab));
        const t=current(),h=deviceOf(t),source=catalog;
        if(!h?.spec.durable||!source||opening)throw Error("Сначала выберите чат через Harbor.");
        await require("./chatFiles").show(vscode,source,h.spec,t,()=>!disposed&&source===catalog&&
            vscode.workspace.isTrusted&&current()?.id===t.id&&current()?.host===t.host);
    });
    bind("places",async()=>{
        if(opening||changing||picker)return;
        const places=get("places",[]),items=places.map(p=>({label:clean(p.name),description:modes[p.mode]+" · "+p.pins.length,p}));
        const choice=await window.showQuickPick([{label:"$(save) Сохранить текущие чаты",save:true},...items,
            ...(items.length?[{label:"$(trash) Удалить рабочее место",remove:true}]:[])],{title:"Рабочие места на этом ПК"});
        if(!choice||disposed||!vscode.workspace.isTrusted)return;
        if(choice.remove){
            const item=await window.showQuickPick(items,{title:"Удалить набор, сохранив чаты"});
            if(item)await save("places",places.filter(p=>p!==item.p));
            return;
        }
        if(choice.save){
            const name=(await window.showInputBox({title:"Название рабочего места",validateInput:v=>
                !v.trim()||v.trim().length>48||places.length>=16||places.some(p=>p.name===v.trim())?"Нужно новое имя до 48 знаков. Можно сохранить 16 наборов.":undefined}))?.trim();
            if(!name||disposed||opening||changing)return;
            const snap=normalized(await run("vscode.getEditorLayout"));
            const tabs=all().map(g=>plus.editor(tabId(g.activeTab)));
            if(!tabs.length||!snap||snap.count!==tabs.length||tabs.some(t=>!t)||new Set(tabs.map(t=>t.id)).size!==tabs.length)
                throw Error("Откройте до трёх разных чатов, по одному в каждой группе.");
            await save("places",places.concat({name,pins:tabs.map(pin),mode,layout:snap.layout,active:window.tabGroups.activeTabGroup.viewColumn-1}));
            return;
        }
        const place=choice.p;
        if(!catalog)await discover();
        const source=catalog;
        for(const target of place.pins){
            const h=deviceOf(target);
            if(!h||source!==catalog)throw Error("Проверьте подключения рабочего места.");
            if(h.data.some(t=>t.id===target.id))continue;
            const {thread}=await source.read(h.spec,call=>call("thread/read",{threadId:target.id,includeTurns:false}));
            const t=require("./deskCatalog").row(thread,h.id);
            if(!t||t.id!==target.id||thread.archived||thread.ephemeral)throw Error("Один из чатов недоступен.");
            h.data.push(t);
        }
        if(source===catalog&&vscode.workspace.isTrusted)await openSet(place.pins,place.mode,place);
    });
    bind("pick",async()=>{
        if(opening)return;
        if(!catalog||picker)return showPicker();
        const column=window.tabGroups.activeTabGroup.viewColumn;
        const buttons=[];
        for(const h of rows){
            buttons.push({label:h.name,kind:vscode.QuickPickItemKind.Separator});
            for(const t of h.data)if(!t.prior&&!t.archived)buttons.push({label:clean(t.title),description:clean(h.name+" · "+t.project),detail:t.cwd,t});
        }
        buttons.unshift({label:"$(layout) Рабочие места",action:"places"},{label:"$(files) Файлы активного чата",action:"files"});
        buttons.push({label:"$(refresh) Обновить список",reload:true});
        const choice=await window.showQuickPick(buttons,{title:"Codex Harbor · Колонка "+column,placeHolder:"Компьютер, проект или чат",matchOnDescription:true,matchOnDetail:true});
        if(!choice)return;
        if(choice.action)return run(cmd+choice.action);
        if(choice.reload){await discover();return run(cmd+"pick");}
        const t=choice.t;
        const selected=selectItems(rows,[pin(t)]);
        opening=true;refresh();
        try{
            await catalog.verify(selected);
            await showTab(t,column-1);
        }finally{opening=false;refresh();}
        await capture();
    });
    bind("chatAccount",async uri=>{
        const id=tabId({input:{uri}})||tabId(window.tabGroups.activeTabGroup.activeTab);
        const t=plus.editor(id),h=deviceOf(t),source=catalog;
        if(!t||!h||!source||opening)throw Error("Открой чат через выбор Codex Harbor.");
        if(!fs.existsSync(path.join(source.dir,"deskStatus.js")))throw Error("Сначала примени подключение в мастере Handoff.");
        const options=async()=>{
            const live=observed(source.dir,h.id);
            if(!live||Date.now()-live.at>60000){
                h.info=await window.withProgress({location:vscode.ProgressLocation.Window,title:"Проверяю "+h.name},()=>source.inspect(h.spec));
                if(live&&(h.info.label!==live.label||h.info.plan!==live.plan))
                    throw Error("Выбранный и активный профили на "+h.name+" различаются. Дождитесь завершения задачи и проверьте вход.");
                return h.info;
            }
            return live;
        };
        const s=await options();
        if(disposed||source!==catalog)return;
        const current=modelOf(t);
        const choices=[{label:"$(settings-gear) Следовать выбору в Codex",description:current?"Снять закрепление":"Активно",reset:true},
            {label:"Автовыбор модели и усилия для каждого сообщения",kind:vscode.QuickPickItemKind.Separator},
            ...Object.entries(autoModes).map(([auto,v])=>({label:"$(sparkle) "+v.label,auto,
                description:(current?.auto===auto?"Активно · ":"")+"до "+v.cap})),
            {label:"Доступно на "+h.name,kind:vscode.QuickPickItemKind.Separator},
            ...s.models.filter(m=>m.efforts.length).map(m=>({label:m.label,description:m.model===current?.model?"Закреплено · "+current.effort:m.preferred?"По умолчанию":"",m}))];
        const pick=await window.showQuickPick(choices,{title:h.name+" · "+describe(s),
            placeHolder:"Только этот чат · закреплённая модель имеет приоритет над полем Codex"});
        if(!pick)return;
        let choice=null;
        if(pick.auto)choice={auto:pick.auto};
        else if(!pick.reset){
            const m=pick.m;
            const effort=await window.showQuickPick(m.efforts.map(label=>({label,description:label===m.defaultEffort?"По умолчанию":""})),
                {title:h.name+" · "+m.label,placeHolder:"Закрепить уровень рассуждения для этого чата"});
            if(!effort)return;
            choice={model:m.model,effort:effort.label};
        }
        if(disposed||source!==catalog||!vscode.workspace.isTrusted)return;
        source.assertCurrent();
        if(!all().some(g=>g.tabs.some(a=>tabId(a)===id))||plus.editor(id)?.host!==h.id)throw Error("Выбрана другая вкладка. Открой настройки ещё раз.");
        setChoice(source.dir,h.id,id,choice);
        refresh();
        window.showInformationMessage(h.name+" · "+shortModel(choice)+" · со следующего сообщения.");
    });
    function tick(){
        refresh();
        clearTimeout(timer);
        timer=setTimeout(()=>capture().catch(()=>{}),500);
    }
    add(window.tabGroups.onDidChangeTabGroups(tick),window.tabGroups.onDidChangeTabs(tick));
    const poll=setInterval(()=>{if(window.state.focused){refresh();capture().catch(()=>{});}},5000);
    poll.unref?.();
    add({dispose(){disposed=true;clearInterval(poll);clearTimeout(timer);catalog?.close();}});
    refresh();
    async function launch(){
        if(!vscode.workspace.isTrusted||disposed)return;
        // Retain the workspace URI, trust, tabs and per-window account. Only
        // replace the old generated title, leaving custom titles untouched.
        const title=vscode.workspace.getConfiguration("window");
        if(title.inspect("title")?.workspaceValue==="Handoff Desk · "+'$'+"{activeEditorShort}"){
            try{await title.update("title",workspace().settings["window.title"],vscode.ConfigurationTarget.Workspace);}
            catch{window.setStatusBarMessage("Codex Harbor · Проверьте заголовок окна в настройках рабочего пространства",6000);}
        }
        if(!get("seen",false)){
            await run("workbench.action.closeSidebar");
            await save("seen",true);
        }
        add(require("./windowDock").watchLaunch(()=>showPicker(true,true).catch(handleError)));
        await showPicker(true);
    }
    if(vscode.workspace.isTrusted)launch().catch(handleError);
    else add(vscode.workspace.onDidGrantWorkspaceTrust(()=>launch().catch(handleError)));
}
module.exports={activateDesk};
