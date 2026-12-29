"use strict";
const path=require("node:path"),fs=require("node:fs"),crypto=require("node:crypto");
const {spawn}=require("node:child_process");
const {createInterface}=require("node:readline");
const {resolveSSH,desktopError}=require("./transport");
const {hostKey}=require("./panelRoutes");
const {load}=require("./model");

function rdpAddress(host){
    if(require("node:net").isIPv4(host)&&/^100\./.test(host)&&Number(host.split(".")[1])>=64&&Number(host.split(".")[1])<=127)return host;
    throw Error("Для RDP укажи проверенный IPv4 Tailscale в подключении SSH.");
}
async function targetAddress(dir,h){
    const peers=load(path.join(dir,"config.json"),{}).remotes||[];
    const peer=peers.find(x=>x.enabled&&hostKey(x)===h.id);
    if(!peer||h.local)throw Error("Выбери удалённый компьютер.");
    const dst=await resolveSSH(peer,dir);
    if(dst.proxy)throw Error("Проверь прямой адрес компьютера.");
    return rdpAddress(dst.host);
}
async function rdp(dir,h){
    const host=await targetAddress(dir,h);
    await new Promise((ok,fail)=>{
        const child=spawn(path.join(process.env.SystemRoot,"System32","mstsc.exe"),["/v:"+host],{stdio:"ignore",detached:true});
        child.once("error",fail);child.once("spawn",()=>{child.unref();ok();});
    });
}
function localScreen(){
    return spawn(path.resolve(__dirname,"../assets/HandoffView.exe"),[],{windowsHide:false});
}
class Screen {
    constructor(start,ended=()=>{}){
        const p=this.child=start();
        this.ended=ended;
        p.once("exit",()=>this.stop());p.once("error",()=>this.stop());
        p.stdin.on("error",()=>this.stop());p.stdout.on("error",()=>this.stop());p.stderr.on("error",()=>this.stop());
        p.stderr.on("data",b=>{this.detail=desktopError(String(b))||this.detail;});
        createInterface({input:p.stdout,crlfDelay:Infinity}).on("error",()=>this.stop()).on("line",s=>{
            if(!this.pending)return;
            if(s!=="WAIT"&&(!s.startsWith("/9j/")||s.length>6*1024*1024||!/^[a-zA-Z0-9+/]+=*$/.test(s)))return this.stop();
            const cb=this.pending;
            this.pending=null;
            clearTimeout(this.timer);
            this.timer=setTimeout(()=>this.stop(),12000);this.timer.unref();
            cb.resolve(s==="WAIT"?{waiting:true}:{image:"data:image/jpeg;base64,"+s});
        });
    }
    frame(mode){
        if(!this.child||this.pending||!["preview","live","large"].includes(mode))return Promise.reject(Error("Показ недоступен."));
        clearTimeout(this.timer);
        return new Promise((resolve,reject)=>{
            this.pending={resolve,reject};
            this.timer=setTimeout(()=>this.stop(),18000);this.timer.unref();
            this.child.stdin.write(mode+"\n");
        });
    }
    stop(){
        const p=this.child;if(!p)return;
        this.child=null;clearTimeout(this.timer);
        const reason=this.detail||"Показ завершён. Проверь разрешение на ПК и доступность рабочего стола.";
        this.pending?.reject(Error(reason));this.pending=null;
        p.stdin.end();setTimeout(()=>{if(p.exitCode===null)p.kill();},2000).unref();
        this.ended(reason);
    }
}
function showScreen(vscode,context,h,openRdp){
    if(!h.spec.screen)throw Error("Просмотр доступен через прямое подключение SSH к удалённому ПК.");
    const panel=vscode.window.createWebviewPanel("codexHandoff.screen","Экран · "+h.name,vscode.ViewColumn.Active,
        {enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[]});
    panel.iconPath=new vscode.ThemeIcon("device-desktop");
    context.subscriptions.push(panel);
    const web=panel.webview,nonce=crypto.randomBytes(18).toString("base64");
    let stream,disposed=false;
    const post=p=>{if(!disposed)void web.postMessage(p);};
    const stop=()=>{const old=stream;stream=null;old?.stop();post({stopped:true});};
    panel.onDidDispose(()=>{disposed=true;stop();});
    panel.onDidChangeViewState(()=>{if(!panel.visible)stop();});
    web.onDidReceiveMessage(async m=>{
        if(disposed||!panel.visible||!vscode.workspace.isTrusted)return stop();
        try{
            if(m.action==="start"&&!stream){
                const next=new Screen(h.spec.screen,reason=>{
                    if(stream===next){stream=null;post({stopped:true,reason});}
                });
                stream=next;
                post({started:true});
            }else if(m.action==="frame"&&stream){
                const current=stream;
                try{
                    const frame=await current.frame(m.mode);
                    if(current===stream&&panel.visible)post(frame);
                }catch(e){
                    // Stop can reject an in-flight frame after a new stream started.
                    if(current===stream)throw e;
                }
            }else if(m.action==="stop")stop();
            else if(m.action==="rdp"){stop();await openRdp();}
            else if(m.action==="focus")await vscode.commands.executeCommand("workbench.action.toggleMaximizeEditorGroup");
            else if(m.action==="window")await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
        }catch(e){stop();post({stopped:true,reason:e.message});}
    });
    web.html=fs.readFileSync(path.join(context.extensionPath,"ui","screen.html"),"utf8").replaceAll("@nonce@",nonce);
}
module.exports={showScreen,Screen,localScreen,rdp,rdpAddress};
