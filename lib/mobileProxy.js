"use strict";
const path=require("node:path"),fs=require("node:fs"),{spawn}=require("node:child_process");
const {createHash,randomUUID}=require("node:crypto");
const {createInterface}=require("node:readline");
const {save}=require("./model");
const {exec}=require("./transport");
const port=18443,ts=path.join(process.env.ProgramW6432||process.env.ProgramFiles||"C:\\Program Files","Tailscale","tailscale.exe");
const tray=path.resolve(__dirname,"../assets/HarborTray.exe");
const supported=process.platform==="win32"&&process.arch==="x64"&&!!process.env.LOCALAPPDATA;
const command="codexHarbor.mobileProxy";
const menu={label:"$(shield) Исключение прокси для Harbor на этом ПК",value:"proxy",op:"proxy"};
const nodeId=s=>typeof s==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(s);
const host=s=>typeof s==="string"&&s.length<=253&&/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(s);
const dns=s=>typeof s==="string"?s.toLowerCase().replace(/\.$/,""):"";
const address=name=>"https://"+name+":"+port;
const revision=bytes=>createHash("sha256").update(bytes).digest("hex").toUpperCase();
const same=(a,b)=>a&&b&&a.local===b.local&&a.id===b.id&&a.name===b.name;
const readNetwork=async()=>JSON.parse(await exec(ts,["status","--json"],6000));

// Only exact MagicDNS names from this tailnet. Never import an invitation,
// a URL from a repository or a user-controlled proxy pattern.
function targets(info){
    const local=info?.Self?.ID,suffix=dns(info?.CurrentTailnet?.MagicDNSSuffix);
    if(info?.BackendState!=="Running"||!nodeId(local)||!host("node."+suffix)||
        !dns(info.Self.DNSName).endsWith("."+suffix))return [];
    const machines=[info.Self,...Object.values(info.Peer||{})];
    const names=new Set(),ids=new Set(),duplicates=new Set(),rows=[];
    for(const node of machines){
        const name=dns(node?.DNSName),id=node?.ID;
        if(!nodeId(id)||!host(name)||!name.endsWith("."+suffix)||name.split(".").length!==suffix.split(".").length+1)continue;
        if(names.has(name))duplicates.add(name);
        if(ids.has(id))duplicates.add(id);
        names.add(name);ids.add(id);
        rows.push({local,id,name,online:node.Online===true});
    }
    return rows.filter(r=>!duplicates.has(r.id)&&!duplicates.has(r.name));
}
function listen(origin,onStatus,onEnd){
    const child=spawn(tray,["proxy-watch"],{windowsHide:true,stdio:["pipe","pipe","ignore"]});
    child.stdin.on("error",()=>{});
    child.on("error",()=>{});
    child.once("close",onEnd);
    createInterface({input:child.stdout}).on("line",onStatus);
    child.stdin.write(origin+"\n");
    return ()=>child.stdin.end();
}
class MobileProxy {
    constructor({dir=path.join(process.env.LOCALAPPDATA||"","CodexHandoff"),network=readNetwork,
        native=(op,input)=>require("./background").helper(tray,op,input),watch=listen,allowed=()=>supported}={}){
        this.file=path.join(dir,"mobile-proxy.json");
        this.lock=path.join(dir,"mobile-proxy.lock");
        this.network=network;this.native=native;this.watch=watch;this.allowed=allowed;
        this.retry=0;this.closed=false;
    }
    active(){return !this.closed&&this.allowed();}
    current(){
        if(!this.active()||!fs.existsSync(this.file))return;
        const stat=fs.lstatSync(this.file);
        if(!stat.isFile()||stat.size>4096)throw Error("config");
        const bytes=fs.readFileSync(this.file),c=JSON.parse(bytes);
        if(c?.format!==1||!nodeId(c.id)||!nodeId(c.local)||!host(c.name))throw Error("config");
        return {local:c.local,id:c.id,name:c.name,revision:revision(bytes)};
    }
    async choices(){return this.active()?targets(await this.network()):[];}
    async enable(target,previous){
        const selected=(await this.choices()).find(t=>same(t,target));
        if(!selected?.online||!this.active()||this.current()?.revision!==previous?.revision)return "changed";
        save(this.file,{format:1,local:selected.local,id:selected.id,name:selected.name,nonce:randomUUID()});
        this.sync();
        return this.check();
    }
    disable(previous){
        if(!this.active()||!previous||this.current()?.revision!==previous.revision)return "changed";
        fs.unlinkSync(this.file);
        this.sync();
        return "disabled";
    }
    async check(){
        if(this.pending)return this.pending;
        const task=this.reconcile().catch(()=>"unavailable");
        this.pending=task;
        try{return await task;}finally{this.pending=null;}
    }
    async reconcile(){
        const c=this.current();
        if(!c)return "disabled";
        const origin=address(c.name);
        const state=await this.native("proxy-check",origin);
        if(state!=="missing"&&state!=="present")return state;
        const peer=(await this.choices()).find(t=>same(t,c));
        if(!peer)return "network";
        if(!peer.online)return "offline";
        if(!this.active()||this.current()?.revision!==c.revision)return "changed";
        if(state==="present")return state;
        return this.native("proxy-add",origin+"\n"+c.revision);
    }
    // WinINet change notifications are local and cheap. Consult Tailscale
    // only on a missing entry or explicit user action, never on every tick.
    sync(){
        let c;
        try{c=this.current();}catch{ /* unreadable settings cannot authorize a watcher */ }
        if(this.reader&&this.reader.revision!==c?.revision){
            this.reader.close();this.reader=null;this.retry=0;
        }
        if(!this.timer||!c||this.reader||Date.now()<this.retry)return;
        // A live reader holds this file without sharing. The native open
        // remains the final arbiter if two windows start simultaneously.
        try{fs.closeSync(fs.openSync(this.lock,"r"));}
        catch(e){if(e.code!=="ENOENT")return;}
        const reader={revision:c.revision};
        const ended=()=>{
            if(this.reader!==reader)return;
            this.reader=null;
            // Another editor or the background tray may own the reader.
            this.retry=Date.now()+30000;
        };
        this.reader=reader;
        try{
            reader.close=this.watch(address(c.name),state=>{
                if(this.reader===reader&&state==="missing"&&this.active())void this.check();
            },ended);
        }catch{ended();}
    }
    start(){
        if(!this.active()||this.timer)return this;
        this.timer=setInterval(()=>this.sync(),15000);
        this.timer.unref();this.sync();return this;
    }
    dispose(){
        this.closed=true;clearInterval(this.timer);
        this.reader?.close();this.reader=null;
    }
}

const messages={
    present:"Точное исключение уже есть. Изменений нет.",
    added:"Исключение Harbor добавлено. Другие правила сохранены.",
    disabled:"Восстановление выключено. Текущий список исключений Windows сохранён.",
    policy:"Прокси управляется политикой Windows. Изменений нет.",
    off:"Ручной прокси сейчас выключен. Проверка повторится при включении.",
    auto:"Включены автоматическая настройка или PAC. Harbor не меняет этот режим.",
    network:"Проверьте сеть Tailscale. Адрес или устройство изменились. Выберите сервер заново.",
    offline:"Сервер Tailscale не в сети. Harbor повторит проверку позже.",
    refresh:"Исключение записано. Проверьте обновление настроек браузера.",
    changed:"Настройки изменились. Повторите проверку.",
    limit:"Список исключений Windows слишком длинный. Изменений нет.",
    cooldown:"Прокси недавно перезаписал правило. Harbor повторит проверку позже.",
    unavailable:"Не удалось проверить настройки. Проверьте Tailscale и доступ к параметрам прокси Windows."
};
async function configure(ui,service){
    if(!service.active())return;
    const c=service.current();
    const choose={label:"$(server) "+(c?"Выбрать другой сервер":"Выбрать сервер Harbor в Tailscale"),action:"enable"};
    const actions=c?[
        {label:"$(sync) Проверить и восстановить сейчас",action:"check"},
        choose,
        {label:"$(circle-slash) Выключить восстановление",description:"Оставить текущие исключения Windows",action:"disable"}
    ]:[choose];
    const item=await ui.showQuickPick(actions,{title:"Harbor · Исключение системного прокси",
        placeHolder:c?"Включено · "+address(c.name):"Выключено · только на этом ПК и для текущего пользователя Windows"});
    if(!item||!service.active())return;
    let result;
    if(item.action==="enable"){
        const rows=(await service.choices()).filter(r=>r.online&&!same(r,c));
        if(!rows.length)return ui.showWarningMessage("Нет других доступных устройств. Проверьте Tailscale и MagicDNS.");
        const pick=await ui.showQuickPick(rows.map(r=>({label:r.name,description:r.id===r.local?"Этот ПК":"",target:r})),
            {title:"На каком компьютере запущен мобильный сервер Harbor?",placeHolder:"Выберите свой сервер из устройств Tailscale в сети"});
        if(!pick||!service.active())return;
        const yes="Включить восстановление";
        const detail=address(pick.target.name)+"\n\nПока Harbor работает, он будет добавлять этот адрес в исключения ручного прокси Windows. "+
            "Приложения с системным прокси смогут открывать его через Tailscale напрямую. Правило сохранится в Windows и после выключения восстановления."+
            (c?" Предыдущее исключение останется в Windows, но Harbor перестанет его восстанавливать.":"");
        if(await ui.showWarningMessage("Восстанавливать исключение для этого адреса на этом ПК?",{modal:true,detail},yes)!==yes)return;
        result=await service.enable(pick.target,c);
    }else if(item.action==="disable")result=service.disable(c);
    else result=await service.check();
    const show=["present","added","disabled","off"].includes(result)?"showInformationMessage":"showWarningMessage";
    void ui[show](messages[result]||messages.unavailable);
}
function activate(vscode,context){
    if(!supported)return;
    const service=new MobileProxy({allowed:()=>vscode.workspace.isTrusted}).start();
    context.subscriptions.push(service,vscode.commands.registerCommand(command,()=>
        configure(vscode.window,service).catch(()=>vscode.window.showWarningMessage(messages.unavailable))));
}
module.exports={MobileProxy,targets,address,activate,configure,command,menu,ts,port};
