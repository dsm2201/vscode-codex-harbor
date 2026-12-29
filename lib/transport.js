"use strict";
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const {spawn,execFile} = require("node:child_process");
const {promisify}=require("node:util");
const {peer,load, key} = require("./model");
const win = process.env.SystemRoot || "C:\\Windows";
const sshExe = path.join(win,"System32","OpenSSH","ssh.exe");
const keygen = path.join(path.dirname(sshExe),"ssh-keygen.exe");
const ps = path.join(win,"System32","WindowsPowerShell","v1.0","powershell.exe");
const identity = path.join(os.homedir(),".ssh","codex_handoff_v1");
const switchRoot=path.join(process.env.APPDATA||os.homedir(),"Code","User","globalStorage","tahaluh.tahaluh-codex-account-switcher");
const switchFile=path.join(switchRoot,"bin","codex-account-profiles");
const publicPart = file => fs.existsSync(file) ? key(fs.readFileSync(file,"utf8")) : "";
const exec = async (exe,args,timeout=9000) => (await promisify(execFile)(exe,args,{windowsHide:true,timeout,maxBuffer:4*1024*1024})).stdout.trim();
const ps64 = text => Buffer.from(text,"utf16le").toString("base64");
async function makeKey() {
    fs.mkdirSync(path.dirname(identity),{recursive:true});
    if (fs.existsSync(identity) || fs.existsSync(identity+".pub")) {
        if (!fs.existsSync(identity) || !fs.existsSync(identity+".pub")) throw Error("Неполная пара ключей Handoff. Проверь папку .ssh. Ничего не перезаписано.");
    } else await exec(keygen,["-q","-t","ed25519","-C","codex-handoff","-f",identity,"-N",""]);
    return publicPart(identity+".pub");
}
const {cliPath}=require("./codexInstall");
// This preference belongs to Handoff, never to the switcher or any open editor.
const pinFile=root=>path.join(root,"ssh-profile.json");
function inboundProfile(root,store,accounts) {
    const pinned=fs.existsSync(pinFile(root));
    try {
        const id=load(pinned?pinFile(root):path.join(store,"selection.json"),{})?.accountId;
        const matches=typeof id==="string"&&id.trim()?accounts.filter(a=>a.id===id):[];
        const profile=pinned?(matches.length===1?matches[0]:null):(matches[0]||accounts[0]);
        return {pinned,profile};
    }catch{return {pinned,profile:null};}
}
function selectedProfile() {
    const accounts=load(path.join(switchRoot,"accounts.json"),{}).accounts?.filter(a=>a.enabled&&a.id&&a.codexHome)||[];
    const root=path.join(path.dirname(switchRoot),"dsm2201.codex-handoff");
    return inboundProfile(root,switchRoot,accounts).profile?.codexHome;
}
function localProcess(cfg,args,{probe=false,probeHome}={}) {
    const env={...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    let exe=cliPath(cfg.extensionRoot);
    if(!exe) throw Error("Официальный Codex для Windows x64 не найден.");
    if (cfg.mode==="switcher") {
        if(probe){
            const home=probeHome||selectedProfile();
            if (!home) throw Error("Выбери рабочий профиль в переключателе Codex.");
            env.CODEX_HOME=home;
            args=["-c","sqlite_home="+JSON.stringify(path.join(os.homedir(),".codex").replaceAll("\\","/")),"-c",'cli_auth_credentials_store="file"',...args];
        } else {
            if(!fs.existsSync(switchFile)) throw Error("Запускатель переключателя недоступен.");
            env.CODEX_ACCOUNT_PROFILES_NATIVE_INTEGRATION="1";
            env.CODEX_ACCOUNT_PROFILES_LAUNCHER_PID=String(process.pid);
            if (process.versions.electron) env.ELECTRON_RUN_AS_NODE="1";
            exe=process.execPath;
            args=[switchFile,...args];
        }
    }
    return spawn(exe,args,{env,windowsHide:true,stdio:args.includes("app-server")?"pipe":"inherit"});
}
// This same fixed command is used as the forced command on keys issued by the wizard.
// No original SSH command or user-provided script is evaluated.
function serverCommand(raw,feature) {
    const {machine,mode,user}=peer(raw);
    const option=!raw.serverKey&&["desk","screen"].includes(feature)?" --"+feature:"";
    const script = [
      "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
      machine ? "if($env:COMPUTERNAME -ne '"+machine+"'){throw 'HANDOFF_MACHINE'}" : "",
      user && !user.includes("@") ? "if($env:USERNAME -ne '"+user+"'){throw 'HANDOFF_USER'}" : "",
      "$r=Join-Path $env:APPDATA 'Code\\User\\globalStorage\\tahaluh.tahaluh-codex-account-switcher'",
      "$x=Join-Path $r 'accounts.json';$env:HANDOFF_PROFILE_HOME=''",
      "$d=Join-Path $env:USERPROFILE '.vscode\\extensions'",
      "$v=@((Get-Content -LiteralPath (Join-Path $d 'extensions.json') -Raw -Encoding UTF8|ConvertFrom-Json)|Where-Object {$_.identifier.id -in 'dsm2201.codex-handoff','dsm2201.codex-handoff-split'})",
      "if($v.Count -ne 1 -or $v[0].relativeLocation -notmatch '^dsm2201\\.codex-handoff(?:-split)?-\\d+\\.\\d+\\.\\d+$'){throw 'HANDOFF_DESKTOP_UPDATE'}",
      "$bridge=Join-Path $d ($v[0].relativeLocation+'\\assets\\HandoffRelay.exe');if(!(Test-Path -LiteralPath $bridge -PathType Leaf)){throw 'HANDOFF_DESKTOP_UPDATE'}",
      "if(!(Test-Path ($d+'\\openai.chatgpt-*\\bin\\windows-x86_64\\codex.exe'))){throw 'HANDOFF_CODEX'}",
      mode==="switcher"?"if(!(Test-Path $x)){throw 'HANDOFF_SWITCHER'}":"",
      mode==="direct"?"": "$s=Join-Path (Split-Path $r) 'dsm2201.codex-handoff\\ssh-profile.json';$pin=Test-Path -LiteralPath $s;"+
        "if($pin -and !(Test-Path -LiteralPath $x)){throw 'HANDOFF_PIN'};if(Test-Path -LiteralPath $x){"+
        "if(!$pin){$s=Join-Path $r 'selection.json'};$id=$null;"+
        "if(Test-Path -LiteralPath $s){try{$id=(Get-Content -LiteralPath $s -Raw -Encoding UTF8|ConvertFrom-Json).accountId}catch{throw 'HANDOFF_PIN'}};"+
        "$a=@((Get-Content -LiteralPath $x -Raw -Encoding UTF8|ConvertFrom-Json).accounts|Where-Object {$_.enabled -and $_.id -and $_.codexHome});"+
        "$m=@($a|Where-Object {$_.id -ceq $id});if($pin -and ($id -isnot [string] -or !$id.Trim() -or $m.Count -ne 1)){throw 'HANDOFF_PIN'};"+
        "$p=$m[0];if(!$p){$p=$a[0]};if(!$p -or !(Test-Path -LiteralPath $p.codexHome -PathType Container)){throw 'HANDOFF_SWITCHER'};"+
        "$env:HANDOFF_PROFILE_HOME=$p.codexHome}",
      option?"if([version]$v[0].version -lt [version]'0.10.0'){throw 'HANDOFF_DESKTOP_UPDATE'}":"",
      "& $bridge"+option
    ].filter(Boolean).join("\n");
    return "powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand "+ps64(script);
}
function options(p, root) {
    const a=["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ConnectTimeout=6","-o","ClearAllForwardings=yes","-o","ForwardAgent=no","-o","UpdateHostKeys=no","-o","ServerAliveInterval=20","-o","ServerAliveCountMax=2"];
    if (p.serverKey) {
        const name = p.port===22?p.host:"["+p.host+"]:"+p.port;
        const file=path.join(root,"host-"+require("node:crypto").createHash("sha256").update(name+" "+p.serverKey).digest("hex"));
        fs.mkdirSync(root,{recursive:true});
        const data=name+" "+p.serverKey+"\n";
        if (!fs.existsSync(file)) {try { fs.writeFileSync(file,data,{flag:"wx"}); } catch(e){if(e.code!=="EEXIST") throw e;}}
        if (fs.readFileSync(file,"utf8")!==data) throw Error("Запись ключа хоста повреждена.");
        a.push("-F","none","-i",identity,"-o","IdentitiesOnly=yes","-o","HostKeyAlgorithms=ssh-ed25519","-o",'UserKnownHostsFile="'+file.replaceAll("\\","/")+'"',"-o","GlobalKnownHostsFile=none");
    }
    if(p.port) a.push("-p",String(p.port));
    if(p.user) a.push("-l",p.user);
    return [...a,p.host];
}
function desktopError(raw) {
    if(/HANDOFF_COOLDOWN/.test(raw))return "Codex несколько раз завершился. Desk приостановил повторные запуски на минуту.";
    if(/HANDOFF_CODEX/.test(raw))return "На целевом ПК нет полного комплекта Codex. Проверь обновление расширения OpenAI.";
    if(/HANDOFF_DESKTOP_TIMEOUT/.test(raw))return "ПК вовремя не подтвердил сеанс Windows. Проверь связь и повтори подключение.";
    if(/HANDOFF_DESKTOP_PROFILE/.test(raw))return "Профиль Windows или рабочий стол не совпал. Войди в нужный сеанс с Проводником.";
    if(/HANDOFF_DESKTOP_LOGIN/.test(raw))return "Войди в Windows на этом ПК под пользователем SSH и оставь сеанс открытым.";
    if(/HANDOFF_DESKTOP_MULTIPLE/.test(raw))return "На этом ПК несколько сеансов. Подключись к нужному рабочему столу.";
    if(/HANDOFF_DESKTOP_UPDATE/.test(raw))return "Обнови Handoff на этом ПК. Для старого ключа по карточке обнови разрешение SSH.";
    if(/HANDOFF_DESKTOP_FAILED/.test(raw))return "Не удалось открыть рабочий стол. Проверь сеанс Windows и планировщик задач на этом ПК.";
}
// Older forced SSH commands can ignore the requested command. Do not send even
// initialize to a legacy service in session 0. No user request is ever retried.
function requireDesktop(child,timeout=14500) {
    const raw=child.stdin;
    const gate=new (require("node:stream").PassThrough)();
    child.stdin=gate;
    let tail="";
    function check(b) {
        tail=(tail+b.toString()).slice(-8192);
        const code=tail.match(/HANDOFF_DESKTOP_(LOGIN|MULTIPLE|UPDATE|FAILED|PROFILE)/);
        if(code)child.desktopIssue=code[0];
        const ready=tail.match(/HANDOFF_DESKTOP_READY=([1-9]\d{0,8})(?=\r|\n|_x000D_)/);
        if(!ready||child.desktopIssue)return;
        child.desktopSession=Number(ready[1]);
        clearTimeout(timer);
        child.stderr.off("data",check);
        gate.pipe(raw);
    }
    const timer=setTimeout(()=>{
        child.desktopIssue||="HANDOFF_DESKTOP_TIMEOUT";
        child.kill();
    },timeout);
    timer.unref();
    raw.on("error",()=>{if(!gate.destroyed)gate.destroy();});
    child.stderr.on("data",check);
    child.once("close",()=>{clearTimeout(timer);child.stderr.off("data",check);gate.destroy();});
    gate.once("finish",()=>{if(!child.desktopSession&&!raw.destroyed)raw.end();});
    return child;
}
// Win32 OpenSSH may stall on its stdin pipe when the caller itself runs under
// sshd. Choose the trusted Windows Git distribution before starting that RPC.
// Never fall back by replaying a command. Keep custom key paths on Win32.
function pipeSSH(p,env=process.env,exists=fs.existsSync){
    if(!env.SSH_CONNECTION||!env.ProgramFiles||p.serverKey||
        (env.HOME&&env.HOME!==env.USERPROFILE))return sshExe;
    const bin=path.join(env.ProgramFiles,"Git","usr","bin","ssh.exe");
    return exists(bin)?bin:sshExe;
}
function remoteProcess(raw,root,feature) {
    const p=peer(raw);
    if(feature==="screen"&&p.serverKey)throw Error("Этот тип ключа не поддерживает показ экрана.");
    const desk=feature==="desk"&&!p.serverKey;
    const child=requireDesktop(spawn(pipeSSH(p),[...(desk?["-C"]:[]),...options(p,root),serverCommand(p,feature)],{windowsHide:true}),desk?28000:undefined);
    child.durable=feature==="desk"&&!p.serverKey;
    return child;
}
function localDeskProcess(cfg,profileHome) {
    // During an update an existing owner may still need an approval or
    // interrupt even if the next installation is not complete yet.
    const exe=cliPath(cfg.extensionRoot)||"";
    const node=path.join(process.env.ProgramW6432||process.env.ProgramFiles,"nodejs","node.exe");
    if(!fs.existsSync(node))throw Error("Для автономного Desk нужен Node.js x64.");
    let home="";
    if(cfg.mode==="switcher"){
        home=profileHome;
        if(!home||!path.isAbsolute(home)||!fs.existsSync(home))throw Error("Выберите профиль Codex на этом ПК.");
    }
    const session=require("node:child_process").execFileSync(ps,["-NoProfile","-NonInteractive","-Command","[Diagnostics.Process]::GetCurrentProcess().SessionId"],{windowsHide:true,timeout:4000,encoding:"utf8"}).trim();
    if(!/^[1-9]\d*$/.test(session))throw Error("Нужен интерактивный сеанс Windows.");
    const env={...process.env,HANDOFF_SESSION:session,HANDOFF_CODEX:exe,HANDOFF_PROFILE_HOME:home};
    for(const k of Object.keys(env))if(/^(?:NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|CODEX_(?:THREAD_ID|TURN_ID|HOME|ACCOUNT_PROFILES_.*|SQLITE_HOME|SHELL.*|INTERNAL.*))$/i.test(k))delete env[k];
    const child=spawn(node,[path.join(__dirname,"deskHost.js")],{cwd:os.homedir(),env,windowsHide:true});
    child.desktopSession=Number(session);child.durable=true;
    const {existing,location}=require("./deskHost");
    const file=location(env),old=existing(file);
    if(old?.runtime===2&&!old.jsonLines&&exe){
        const {Engine,readLostPage}=require("./deskRuntime");
        const recover=({method,params,current,live})=>readLostPage({
            method,params,live,current:()=>current()&&existing(file)?.pipe===old.pipe,
            open(){
                const args=["app-server"],readerEnv={...env};
                if(home){
                    readerEnv.CODEX_HOME=home;
                    args.unshift("-c","sqlite_home="+JSON.stringify(path.join(os.homedir(),".codex").replaceAll("\\","/")),"-c",'cli_auth_credentials_store="file"');
                }
                return new Engine({exe},args,readerEnv,(reader,m)=>{
                    if(m.method&&m.id!==undefined)reader.send({id:m.id,error:{code:-32000,message:"Read only"}});
                },()=>{});
            }
        });
        // A webview requests several pages concurrently. Never fan out a
        // stalled connection into many app-servers. Recheck each queued page.
        let last=Promise.resolve();
        child.recoverPage=options=>{
            const result=last.then(()=>recover(options));
            last=result.catch(()=>{});
            return result;
        };
    }
    return child;
}
async function resolveSSH(raw,root) {
    const p=peer(raw);
    if(p.serverKey)return p;
    const text=await exec(sshExe,["-G",...options(p,root)]);
    const read=k=>text.match(new RegExp("^"+k+" (.+)$","mi"))?.[1]?.trim();
    return {host:read("hostname"),port:Number(read("port")),user:read("user"),proxy:!!(read("proxycommand")||read("proxyjump"))};
}
module.exports={ps,ps64,exec,sshExe,keygen,identity,publicPart,makeKey,cliPath,serverCommand,localProcess,remoteProcess,options,resolveSSH,switchFile,selectedProfile,inboundProfile,pinFile,requireDesktop,desktopError};
module.exports.localDeskProcess=localDeskProcess;
module.exports.pipeSSH=pipeSSH;
module.exports.switchRoot=switchRoot;
