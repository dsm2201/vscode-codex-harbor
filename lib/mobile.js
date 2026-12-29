"use strict";
const path=require("node:path"),{spawn}=require("node:child_process");
const {exec}=require("./transport");
const {serverFor,random}=require("../desk/server");
const {Desk}=require("../desk/desk");
const {devices}=require("../desk/connections");
const {Screen,localScreen}=require("./screen");
const ts=path.join(process.env.ProgramW6432||process.env.ProgramFiles||"C:\\Program Files","Tailscale","tailscale.exe");
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function status(){
    return JSON.parse(await exec(ts,["serve","status","--json"]))||{};
}
class Mobile {
    constructor(root,changed=()=>{}){
        this.root=root;this.changed=changed;this.enabled=false;
    }
    async start(){
        if(this.opening)return this.opening;
        if(this.enabled)return;
        this.opening=this.launch().catch(e=>{this.dispose();throw e;}).finally(()=>this.opening=null);
        return this.opening;
    }
    async launch(){
        const info=JSON.parse(await exec(ts,["status","--json"]));
        const name=info.Self?.DNSName?.replace(/\.$/,"");
        if(info.BackendState!=="Running"||!name||!/^[a-z0-9.-]+\.ts\.net$/i.test(name))
            throw Error("Открой Tailscale и проверь MagicDNS и HTTPS.");
        const port=18443,config=await status();
        if(JSON.stringify(config).includes(String(port)))throw Error("Порт мобильного Desk уже используется. Проверь другие окна.");
        const specs=devices(this.root,true,require("./deskProfile").windowIdentity());
        if(specs.some(s=>!s.durable))throw Error("Обнови подключения на всех ПК для работы с телефона.");
        this.origin="https://"+name+":"+port;
        this.desk=new Desk(specs);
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
        if(active.AllowFunnel?.[name+":"+port]||this.child!==child||this.closed)throw Error("Доступ к телефону закрыт.");
        this.enabled=true;
        this.timeout=setTimeout(()=>this.dispose(),3600000);
        this.timeout.unref();this.changed(true);
    }
    link(){
        if(!this.enabled)throw Error("Нет подключения.");
        this.grant=random();this.until=Date.now()+60000;
        return this.origin+"/#"+this.grant;
    }
    claim(token){
        if(!this.enabled||!this.grant||this.grant!==token||this.until<Date.now())return false;
        this.grant=null;this.stopScreen();this.changed(true,true);
        return true;
    }
    stopScreen(){
        const old=this.view;this.view=null;old?.stream.stop();
    }
    async screen(p){
        const spec=this.desk.hosts.get(p.host)?.spec;
        if(!spec||!this.enabled||!/^[a-f0-9-]{36}$/i.test(p.id))throw Error("Выберите ПК.");
        if(p.mode==="stop"){
            if(this.view?.id===p.id)this.stopScreen();
            return {stopped:true};
        }
        if(!["preview","live","large"].includes(p.mode))throw Error("Проверь качество изображения.");
        if(!this.view){
            const start=spec.local?localScreen:spec.screen;
            if(!start)throw Error("Для этого подключения просмотр недоступен.");
            const stream=new Screen(start,()=>{if(this.view?.stream===stream)this.view=null;});
            this.view={stream,id:p.id,host:p.host};
        }
        const v=this.view;
        if(v.id!==p.id||v.host!==p.host)throw Error("Заверши текущий просмотр.");
        const frame=await v.stream.frame(p.mode);
        if(v!==this.view)throw Error("Показ отключён.");
        return frame;
    }
    dispose(){
        this.enabled=false;this.grant=null;
        clearTimeout(this.timeout);
        this.stopScreen();
        const p=this.child;this.child=null;
        if(p&&p.exitCode===null)p.kill();
        this.server?.close();this.server?.closeAllConnections();
        for(const h of this.desk?.hosts.values()||[])h.bridge.disconnect();
        this.changed(false);
    }
}
function mobilePanel(vscode,context,button,desktops){
    let panel,timer;
    const service=new Mobile(context.globalStorageUri.fsPath,(on,paired)=>{
        button.text=on?"$(device-mobile)  Вкл":"$(device-mobile)";
        if(paired||!on)panel?.dispose();
        if(paired)vscode.window.showInformationMessage("Codex Harbor · Телефон подключён.");
    });
    service.desktops=desktops;
    async function show(){
        if(!service.enabled)desktops(true);
        if(service.enabled){
            const choice=await vscode.window.showQuickPick(["Отключить доступ с телефона","Показать новый QR-код"],{title:"Codex Harbor · Доступ через Tailscale включён"});
            if(!choice)return;
            if(choice.startsWith("Отключить")){service.dispose();return;}
        }else{
            const yes=await vscode.window.showWarningMessage("Подключить телефон через Tailscale на час?",{modal:true,
                detail:"Человек с одноразовым QR-кодом в твоей сети сможет читать чаты, отправлять задания и отвечать на запросы Codex. Закрой доступ кнопкой телефона внизу Desk."},"Включить");
            if(!yes)return;
            await service.start();
        }
        if(!vscode.workspace.isTrusted){service.dispose();return;}
        panel?.dispose();
        const link=service.link();
        const qr=require("../assets/qrcode")(0,"M");qr.addData(link);qr.make();
        panel=vscode.window.createWebviewPanel("codexHandoff.pair","Codex Harbor · Телефон",vscode.ViewColumn.Active,{enableScripts:false,localResourceRoots:[]});
        const current=panel;
        panel.onDidDispose(()=>{if(panel===current){service.grant=null;panel=null;clearTimeout(timer);}});
        const address=new URL(service.origin).host;
        panel.webview.html='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; style-src 'unsafe-inline'; img-src data:"+'"><style>body{text-align:center;padding:20px}img{max-width:min(360px,95%);height:auto;image-rendering:pixelated}p{line-height:1.55;overflow-wrap:anywhere}</style><h2>Открой на телефоне</h2><p>Включи Tailscale и наведи камеру на код.<br>Код одноразовый, действует 60 секунд.</p>'+qr.createImgTag(6,30,"Одноразовый код")+'<p>Оставь окно Desk открытым. Доступ отключится через час<br>или по кнопке телефона в строке состояния.</p><p>Если браузер сообщает об ошибке соединения, проверь маршрут.<br>Адрес <b>'+address+'</b> должен открываться через Tailscale. Проверь настройки прокси на телефоне.</p>';
        timer=setTimeout(()=>{if(panel===current)panel.dispose();},60000);
    }
    context.subscriptions.push({dispose(){service.closed=true;service.dispose();clearTimeout(timer);}});
    return show;
}
module.exports={Mobile,mobilePanel,status};
