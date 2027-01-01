"use strict";
const path=require("node:path"),{spawn}=require("node:child_process");
const {exec}=require("./transport");
const {serverFor,random}=require("../desk/server");
const {Desk}=require("../desk/desk");
const {devices}=require("../desk/connections");
const {Screen,localScreen}=require("./screen");
const {MobileTrust,scopeFor}=require("./mobileTrust");
const {ts,port,menu:proxyItem,command:proxyCommand}=require("./mobileProxy");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function status(){
    return JSON.parse(await exec(ts,["serve","status","--json"]))||{};
}
class Mobile {
    constructor(root,changed=()=>{},approve=async()=>false){
        this.root=root;this.changed=changed;this.enabled=false;
        this.trust=new MobileTrust(path.join(root,"mobile"),
            async ip=>JSON.parse(await exec(ts,["whois","--json",ip],5000)),approve);
    }
    async start(mode="temporary"){
        if(this.opening)return this.opening;
        if(this.enabled)return;
        this.opening=this.launch(mode).catch(e=>{this.dispose();throw e;}).finally(()=>this.opening=null);
        return this.opening;
    }
    async launch(mode){
        this.mode=mode;
        const info=JSON.parse(await exec(ts,["status","--json"]));
        const name=info.Self?.DNSName?.replace(/\.$/,"");
        if(info.BackendState!=="Running"||!name||!/^[a-z0-9.-]+\.ts\.net$/i.test(name))
            throw Error("Открой Tailscale и проверь MagicDNS и HTTPS.");
        const config=await status();
        if(JSON.stringify(config).includes(String(port)))throw Error("Порт мобильного Desk уже используется. Проверь другие окна.");
        const specs=this.specs?this.specs():devices(this.root,true,require("./deskProfile").windowIdentity());
        if(specs.some(s=>!s.durable))throw Error("Обнови подключения на всех ПК для работы с телефона.");
        this.origin="https://"+name+":"+port;
        if(mode!=="temporary"){
            this.scope=scopeFor(info.Self.ID,this.origin,specs);
            this.bound=this.scope?.();
            if(!this.bound||!this.current()||mode==="trusted"&&!this.paired().length)
                throw Error("Проверь профиль Codex, подключения и привязку устройства.");
        }
        if(this.closed)throw Error("Окно закрыто.");
        this.desk=new Desk(specs);
        for(const h of this.desk.hosts.values())h.notify=(id,event)=>this.push?.notify(h.spec.id,id,event);
        const server=this.server=serverFor(this.desk,path.join(this.root,"mobile"),this);
        await new Promise((ok,fail)=>{
            server.once("error",fail);server.listen(0,"127.0.0.1",ok);
        });
        if(this.closed)throw Error("Окно закрыто.");
        const endpoint="http://127.0.0.1:"+server.address().port;
        const child=this.child=spawn(ts,["serve","--https="+port,endpoint],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
        let ready=false,output="";
        child.stdout.on("data",chunk=>{
            output=(output+chunk.toString()).slice(-8192);
            if(output.includes(this.origin))ready=true;
        });
        child.stderr.resume();
        const onExit=()=>{if(child===this.child)this.dispose();};
        child.once("error",onExit);child.once("exit",onExit);
        for(let i=0;i<50&&!ready&&this.child===child;i++)await pause(200);
        if(!ready||this.child!==child)throw Error("Не удалось запустить Tailscale Serve. Проверь HTTPS и порт 18443.");
        const active=await status();
        if([active,...Object.values(active.Foreground||{})].some(s=>s?.AllowFunnel?.[name+":"+port])||
            this.child!==child||this.closed)throw Error("Доступ к устройству закрыт.");
        if(!this.current())throw Error("Профиль или подключения изменились.");
        this.enabled=true;
        this.watchStorage();
        if(mode==="temporary")this.timeout=setTimeout(()=>this.dispose(),3600000).unref();
        else this.guard=setInterval(()=>{
            if(!this.current()||this.mode==="trusted"&&!this.paired().length)this.dispose();
        },30000).unref();
        this.changed(true);
    }
    watchStorage(){
        if(!this.enabled||this.workers?.paused){
            this.storageWatch?.dispose();this.storageWatch=null;
            return;
        }
        if(!this.storageWatch&&this.mode!=="temporary"&&this.push){
            const {watch,alerts}=require("./storage");
            this.storageWatch=watch(this.root,async rows=>{
                if(!this.enabled||this.mode!=="trusted"||!this.current())return;
                const worst=Math.max(0,...alerts(rows).map(x=>x.level));
                if(!worst&&rows.some(r=>r.error))return;
                await Promise.allSettled(this.paired().map(r=>this.push.storage(r.id,worst)));
            });
        }
    }
    paired(){
        return this.trust.list().filter(r=>r.scope===this.bound);
    }
    current(id){
        if(this.closed)return false;
        if(this.mode==="temporary"||!this.mode)return !id;
        try{
            this.checkWindow?.();
            return !!this.bound&&this.scope()===this.bound&&(!id||this.trust.read(id)?.scope===this.bound);
        }catch{return false;}
    }
    link(selected,guest=false){
        if(!this.enabled)throw Error("Нет подключения для нового устройства.");
        this.attempt=null;
        this.selected=selected;
        this.guestInvite=guest&&this.mode==="trusted";
        this.grant=random();this.until=Date.now()+60000;
        return this.origin+"/#"+this.grant;
    }
    async claim(token,peer,signal){
        if(this.enabled&&this.takeInvitation&&this.current()){
            const q=this.takeInvitation(token);
            if(!q)return false;
            this.grant=token;this.until=q.until;this.guestInvite=false;
        }
        if(!this.enabled||!this.grant||this.grant!==token||this.until<=Date.now())return false;
        this.grant=null;
        let secret,id;
        if(this.mode==="pair"||this.mode==="trusted"&&!this.guestInvite){
            const attempt=this.attempt={};
            const valid=()=>!signal?.aborted&&this.enabled&&this.attempt===attempt&&this.until>Date.now()&&this.current();
            try{
                const paired=await this.trust.pair(peer,this.bound,valid);
                if(!paired)return false;
                id=paired.record.id;this.mode="trusted";secret=paired.secret;
            }finally{
                if(this.attempt===attempt){
                    this.attempt=null;
                    if(!id&&this.mode==="pair")this.dispose();
                }
            }
        }
        if(!id)this.stopGuest();
        this.changed(true,true);
        return {secret,id,selected:this.selected};
    }
    async resume(peer,secret){
        if(this.mode!=="trusted"||!this.enabled||!this.current())return;
        const record=await this.trust.verify(peer,secret,this.bound);
        if(record&&this.enabled&&this.current(record.id))return {secret,id:record.id};
    }
    forget(id,response){
        this.trust.forget(id);
        this.server?.revoke(id);
        if(this.view?.owner===id)this.stopScreen();
        this.push?.forget(id);
        if(this.mode==="trusted"&&!this.paired().length){
            if(response)response.once("finish",()=>this.dispose());
            else this.dispose();
        }
    }
    stopGuest(){
        clearTimeout(this.guestTimer);
        this.guestTimer=null;
        this.server?.revoke(undefined);
        if(this.view&&!this.view.owner)this.stopScreen();
    }
    guestSession(){
        if(this.mode==="trusted")this.guestTimer=setTimeout(()=>this.stopGuest(),3600000).unref();
    }
    stopScreen(){
        const old=this.view;this.view=null;old?.stream.stop();
    }
    async screen(p,owner){
        const spec=this.desk.hosts.get(p.host)?.spec;
        if(!spec||!this.enabled||!/^[a-f0-9-]{36}$/i.test(p.id))throw Error("Выберите ПК.");
        if(p.mode==="stop"){
            if(this.view?.id===p.id&&this.view.owner===owner)this.stopScreen();
            return {stopped:true};
        }
        if(!["preview","live","large"].includes(p.mode))throw Error("Проверь качество изображения.");
        if(!this.view){
            const start=spec.local?localScreen:spec.screen;
            if(!start)throw Error("Для этого подключения просмотр недоступен.");
            const stream=new Screen(start,()=>{if(this.view?.stream===stream)this.view=null;});
            this.view={stream,id:p.id,host:p.host,owner};
        }
        const v=this.view;
        if(v.id!==p.id||v.host!==p.host||v.owner!==owner)throw Error("Заверши текущий просмотр.");
        const frame=await v.stream.frame(p.mode);
        if(v!==this.view)throw Error("Показ отключён.");
        return frame;
    }
    dispose(){
        this.enabled=false;this.grant=null;this.attempt=null;
        this.storageWatch?.dispose();this.storageWatch=null;
        this.push?.reset();
        this.scope=null;this.bound=null;this.mode=null;
        clearTimeout(this.timeout);
        clearTimeout(this.guestTimer);this.guestTimer=null;
        clearInterval(this.guard);
        this.stopScreen();
        const p=this.child;this.child=null;
        if(p&&p.exitCode===null)p.kill();
        this.server?.close();this.server?.closeAllConnections();
        for(const h of this.desk?.hosts.values()||[])h.bridge.disconnect();
        this.server=null;this.desk=null;this.workers=null;
        this.changed(false);
    }
}
function mobilePanel(vscode,context,button,desktops,activeChat){
    const {window,workspace}=vscode;
    let panel,timer,retry,choosing=false;
    const service=new Mobile(context.globalStorageUri.fsPath,(on,paired)=>{
        button.text=on?"$(device-mobile)  Вкл":"$(device-mobile)";
        button.tooltip=on?"Доступ через Tailscale · Управление устройствами":"Подключить телефон или ПК через Tailscale";
        if(paired||!on)panel?.dispose();
        if(paired)window.showInformationMessage("Codex Harbor · Устройство подключено.");
        if(on&&service.mode==="trusted")void bg.prepare().catch(()=>{button.tooltip="Проверьте фоновый доступ в диагностике Harbor.";});
        if(!on&&!service.closed)bg.disarm();
        if(!on)restore(30000);
    },async name=>{
        const choice=await window.showWarningMessage("Доверять устройству «"+(name||"Tailscale")+"»?",{modal:true,
            detail:"Сверь имя устройства в Tailscale. Этот браузер сможет читать чаты, просматривать экран, отправлять задания и отвечать на запросы Codex. При запуске Harbor доступ возобновится для этого профиля. Отозвать его можно через значок телефона."},"Доверять");
        return choice==="Доверять";
    });
    service.desktops=desktops;
    service.checkWindow=()=>{
        if(!workspace.isTrusted)throw Error("Проверь доверие к рабочей области.");
        desktops(true);
    };
    service.push=new (require("./mobilePush").MobilePush)(context.secrets,id=>service.enabled&&service.current(id));
    const bg=require("./background").controller(vscode,context,service,button,invite);
    // Only the dedicated, trusted Desk window has a catalog. On a cold boot
    // both the account selection and Tailscale can arrive later than the UI.
    function restore(delay=1500){
        clearTimeout(retry);
        if(service.closed||bg.stopped()||!service.trust.list().length)return;
        retry=setTimeout(async()=>{
            if(service.closed||service.enabled||!workspace.isTrusted)return;
            if(choosing||service.opening)return restore(5000);
            try{
                service.checkWindow();
                bg.wake();
                if(await bg.ensure())return;
                await bg.resumePush();
                await service.start("trusted");
            }catch{
                button.tooltip="Устройства сохранены. Проверь Tailscale, профиль и подключения. Повторю автоматически.";
                restore(60000);
            }
        },delay).unref();
    }
    function invite(copy,guest,external,address){
        panel?.dispose();
        const link=external||service.link(activeChat?.(),guest);
        const qr=require("../assets/qrcode")(0,"M");qr.addData(link);qr.make();
        panel=window.createWebviewPanel("codexHandoff.pair","Codex Harbor · Подключение",vscode.ViewColumn.Active,{enableScripts:false,localResourceRoots:[]});
        const current=panel;
        panel.onDidDispose(()=>{
            if(panel!==current)return;
            panel=null;clearTimeout(timer);service.grant=null;service.attempt=null;
            if(external)bg.cancel();
            if(service.mode==="pair")service.dispose();
        });
        const trusted=!guest;
        const guide=trusted?"Подтверди имя устройства на этом ПК. Затем добавь Harbor на домашний экран телефона или установи приложение в браузере другого ПК.":"Доступ действует один час, пока открыто окно Harbor.";
        panel.webview.html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; style-src 'unsafe-inline'; img-src data:"+'"><style>body{max-width:570px;margin:auto;text-align:center;padding:24px}img{max-width:min(320px,95%);height:auto;image-rendering:pixelated}p{line-height:1.55;overflow-wrap:anywhere}code{user-select:all}</style><h2>'+(copy?"Ссылка для другого ПК скопирована":"Открой Harbor на телефоне")+'</h2><p>Включи Tailscale и '+(copy?"открой ссылку из буфера обмена на другом ПК":"наведи камеру на код")+'.<br>Приглашение одноразовое, действует 60 секунд.</p>'+qr.createImgTag(6,30,"Одноразовый код")+'<p>'+guide+'</p>'+(trusted?'<p>Постоянный адрес для доверенных устройств<br><code>'+(address||service.origin)+'/</code></p>':'');
        timer=setTimeout(()=>{if(panel===current)panel.dispose();},60000);
        if(copy)return vscode.env.clipboard.writeText(link);
    }
    async function choose(){
        if(await bg.choose())return;
        const list=service.trust.list();
        const temp=service.enabled&&service.mode==="temporary";
        const options=temp?[{label:"Показать новый QR-код на час",value:"guest"}]:[
            {label:"$(device-mobile) Доверить телефон по QR-коду",value:"qr"},
            {label:"$(link) Скопировать приглашение для другого ПК",value:"link"}
        ];
        if(service.enabled&&!temp)options.push({label:"$(copy) Скопировать постоянный адрес",value:"address"});
        if(service.mode==="trusted"&&service.paired().length)
            options.push({label:"$(vm-running) Работать после закрытия VS Code",value:"background"});
        if(!temp)options.push({label:"Временный QR-код на час",value:"guest"});
        if(!service.enabled&&list.length)
            options.unshift({label:"$(debug-start) Возобновить доступ, пока открыто окно Harbor",value:"resume"});
        if(temp||service.guestTimer)options.push({label:"Отключить временный доступ",value:"stop"});
        options.push(proxyItem);
        if(list.length){
            options.push({kind:vscode.QuickPickItemKind.Separator,label:"Доверенные устройства"});
            for(const r of list)options.push({label:"$(circle-slash) Отозвать доступ · "+r.name,description:r.id.slice(0,6),revoke:r.id});
        }
        const item=await window.showQuickPick(options,{title:"Codex Harbor · Доступ через Tailscale",placeHolder:"Подключи устройство или управляй доступом"});
        if(!item||service.closed)return;
        if(item.value==="proxy")return vscode.commands.executeCommand(proxyCommand);
        if(item.revoke){
            if(await window.showWarningMessage("Отозвать доступ к Harbor для этого устройства?",{modal:true},"Отозвать")==="Отозвать"){
                service.forget(item.revoke);
                if(!service.enabled)restore();
            }
            return;
        }
        if(item.value==="background")return bg.enable();
        if(item.value==="resume"){
            service.checkWindow();
            await bg.resumePush();
            await service.start("trusted");
            bg.restart();return;
        }
        if(item.value==="stop"){if(temp)service.dispose();else service.stopGuest();return;}
        if(item.value==="address")return vscode.env.clipboard.writeText(service.origin+"/");
        if(item.value!=="guest"&&list.length>=16)throw Error("Уже есть 16 привязок. Отзови доступ старого устройства.");
        if(item.value==="guest"&&!temp&&!await window.showWarningMessage("Разрешить доступ на час?",{modal:true,
            detail:"Устройство с одноразовым QR-кодом в Tailscale сможет читать чаты, просматривать экран, отправлять задания и отвечать на запросы Codex."},"Включить"))return;
        if(service.mode==="pair")panel?.dispose();
        service.checkWindow();
        bg.restart();
        await bg.resumePush();
        await service.start(item.value==="guest"?(list.length?"trusted":"temporary"):"pair");
        if(!workspace.isTrusted||service.closed){service.dispose();return;}
        await invite(item.value==="link",item.value==="guest");
    }
    async function show(){
        if(choosing)return;
        choosing=true;
        try{await service.opening?.catch(()=>{});await choose();}
        finally{choosing=false;}
    }
    show.restore=restore;
    const monitor=setInterval(()=>{
        if(!workspace.isTrusted||service.closed||choosing)return;
        if(!bg.configured()){
            if(service.enabled&&service.mode==="trusted")void bg.prepare().catch(()=>{});
            return;
        }
        if(service.enabled)service.dispose();
        void bg.ensure().catch(()=>{button.tooltip="Проверьте фоновый доступ в диагностике Harbor.";});
    },12000);
    monitor.unref();
    context.subscriptions.push({dispose(){service.closed=true;bg.cancel();service.dispose();clearInterval(monitor);clearTimeout(timer);clearTimeout(retry);}});
    return show;
}
module.exports={Mobile,mobilePanel,status};
