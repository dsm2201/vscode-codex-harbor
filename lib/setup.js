"use strict";
const path=require("node:path");
const fs=require("node:fs");
const os=require("node:os");
const crypto=require("node:crypto");
const {spawn}=require("node:child_process");
const {ps,ps64,serverCommand,exec,switchFile,resolveSSH}=require("./transport");
const {load,save,peer}=require("./model");
const {rpcTest}=require("./check");
const {samePath}=require("./windows");
const base=path.resolve(__dirname,"..");
const uid=()=>crypto.randomUUID();

// Publish dependencies before consumers. New processes see complete files,
// existing Node processes keep their loaded modules and authenticated pipes.
const scripts=["rpcLines.js","codexInstall.js","model.js","diagnose.js","exchange.js","outcomes.js","deskFeed.js","deskActivity.js","ownerUpgrade.js","deskRuntime.js",
    "skillRoutes.js","chatProjects.js","chatDirectory.js","windowUpdate.js","compaction.js","threadHistory.js","sessionUsage.js","continuity.js","transport.js",
    "moveFiles.js","moveHistory.js","executorSocket.js","remoteWorkspace.js","moveHost.js","deskVoice.js","deskHost.js","panelRoutes.js","deskStatus.js","deskProfile.js",
    "callLog.js","deskActions.js","remoteImages.js","modelPolicy.js","router.js","run.js"];
const edition=require("../package.json").version;
function syncScripts(dir){
    let changed=false;
    const stamp=path.join(dir,"launcher.json");
    const previous=load(stamp,null)?.version;
    if(previous&&require("./releases").newer(previous,edition))return false;
    const files=scripts.map(name=>[path.join(dir,name),fs.readFileSync(
        name==="rpcLines.js"?require.resolve("../profiles/bin/rpc-lines"):path.join(base,"lib",name))]);
    const ws=fs.existsSync(path.join(base,"lib/ws/index.js"))?path.join(base,"lib/ws"):path.dirname(require.resolve("ws"));
    fs.mkdirSync(path.join(dir,"ws/lib"),{recursive:true});
    for(const name of require("./executorSocket").files)
        files.unshift([path.join(dir,"ws",name),fs.readFileSync(path.join(ws,name))]);
    files.push([stamp,Buffer.from(JSON.stringify({version:edition}))]);
    for(const [dest,src] of files){
        if(fs.existsSync(dest)&&fs.readFileSync(dest).equals(src))continue;
        const tmp=dest+"."+uid();
        try{
            fs.writeFileSync(tmp,src,{flag:"wx"});
            fs.renameSync(tmp,dest);
        }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
        changed=true;
    }
    return changed;
}
function refreshLauncher(root,settings){
    const file=load(path.join(root,"rollback.json"),null)?.file;
    if(!file||!samePath(file,settings.read())||path.basename(file)!=="CodexHandoff.exe")return false;
    const dir=path.dirname(file);
    if(!samePath(path.dirname(dir),path.join(root,"versions"))||!/^[a-f0-9-]{36}$/i.test(path.basename(dir))||
       !fs.existsSync(file)||!fs.existsSync(path.join(dir,"config.json"))||
       !samePath(fs.realpathSync(dir),path.join(fs.realpathSync(root),"versions",path.basename(dir))))return false;
    return syncScripts(dir);
}
function stage(root,config,runtime=process.execPath) {
    const dir=path.join(root,"versions",uid());
    fs.mkdirSync(dir,{recursive:true});
    syncScripts(dir);
    const file=path.join(dir,"CodexHandoff.exe");
    fs.copyFileSync(path.join(base,"assets","CodexHandoff.exe"),file);
    fs.writeFileSync(path.join(dir,"runtime.path"),runtime);
    save(path.join(dir,"config.json"),config);
    return file;
}
async function install({root,settings,config,runtime,expected}) {
    const file=stage(root,config,runtime);
    const child=spawn(file,["app-server"],{windowsHide:true,cwd:path.dirname(file),env:{...process.env,HANDOFF_PREVIEW:"1"}});
    const result=await rpcTest(child,{local:true},30000);
    if (!result.ok)throw Error("Пробный запуск не прошёл. "+result.error+" Настройки VS Code сохранены без изменений.");
    if(settings.read()!==expected)throw Error("Путь Codex изменился во время проверки. Обнови состояние.");
    const history=path.join(root,"rollback.json");
    const previous=load(history,null);
    const record={file,old:expected??null,unset:expected===undefined,at:Date.now(),previous};
    save(history,record);
    try {await settings.set(file);}
    catch(e){save(history,previous);throw e;}
    if(!samePath(settings.read(),file))throw Error("Другое расширение поменяло путь Codex. Проверь конфликт с переключателем.");
    return file;
}
async function rollback(root,settings) {
    const file=path.join(root,"rollback.json");
    const last=load(file,null);
    if(!last||!samePath(settings.read(),last.file))throw Error("Текущая настройка уже изменилась. Чужой путь не перезаписываю.");
    if(last.old && !fs.existsSync(last.old))throw Error("Прежний запускатель отсутствует. Сначала восстанови его или сбрось путь Codex в настройках.");
    await settings.set(last.unset?undefined:last.old);
    save(file,last.previous);
}
function discoverLegacy(current) {
    const dir=path.join(path.dirname(switchFile),"windows-x64");
    if(!fs.existsSync(dir))return [];
    const candidates=fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isDirectory()&&!x.isSymbolicLink())
        .map(x=>path.join(dir,x.name,"multiplex.config.json")).filter(f=>fs.existsSync(f))
        .sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
    if(current) candidates.sort((a,b)=>Number(path.dirname(b).toLowerCase()===path.dirname(current).toLowerCase())-Number(path.dirname(a).toLowerCase()===path.dirname(current).toLowerCase()));
    for (const file of candidates) {
        try {
            const c=load(file);
            if(!c.mesh)continue;
            return c.remotes.map(p=>peer({name:p.name,host:p.ssh,machine:p.machine}));
        }catch{}
    }
    return [];
}
async function hydrateLegacy(rows,root) {
    return Promise.all(rows.map(async p=>{
        try{
            const info=await resolveSSH(p,root);
            return {...peer({...p,user:info.user,port:info.port}),aliasHost:info.host,id:uid()};
        }catch{return {...p,id:uid()};}
    }));
}
function tag(key) {return crypto.createHash("sha256").update(key).digest("hex").slice(0,32);}
function request(action,self,p) {
    if(!["server","client","allow","revoke"].includes(action))throw Error("Неизвестный шаг");
    const data={action};
    if(p) {
        const other=peer(p);
        if(!other.publicKey)throw Error("Нужна публичная карточка второго ПК.");
        Object.assign(data,{machine:os.hostname(),login:os.userInfo().username,ip:other.host,
            port:self.port||22,tag:tag(other.publicKey),key:other.publicKey,command:serverCommand(self)});
    }
    return data;
}
async function elevated(q) {
    const b64=Buffer.from(JSON.stringify(q)).toString("base64");
    const file=path.join(base,"scripts","access.ps1").replaceAll("'","''");
    const payload=ps64("$ErrorActionPreference='Stop'; & '"+file+"' -Request '"+b64+"';exit $LASTEXITCODE");
    const command="$ErrorActionPreference='Stop';try{$p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '-NoLogo -NoProfile -NonInteractive -EncodedCommand "+payload+"' -WindowStyle Hidden -Verb RunAs -Wait -PassThru;[Console]::Write($p.ExitCode)}catch{[Console]::Write('cancel')}";
    let code;
    try{code=await exec(ps,["-NoProfile","-NonInteractive","-Command",command],600000);}
    catch{throw Error("Windows не вернула результат. Проверь состояние перед повтором.");}
    if(code==="0")return;
    const messages={cancel:"Запрос Windows отменён.",11:"Нужны права администратора.",12:"Windows просит перезагрузку. Сохрани работу и перезагрузи компьютер.",14:"Вход выполнен под другим пользователем. Для управляемого доступа нужна локальная учётная запись администратора. Можно использовать готовый SSH.",16:"Проверь каталог OpenSSH и службу sshd.",17:"Этот ключ уже есть в других настройках. Проверь их вручную.",18:"Windows не смогла защитить файл ключей.",19:"Ключи изменились. Повтори проверку."};
    throw Error(messages[code]||"Windows не выполнила шаг ("+code+"). Проверь компоненты OpenSSH, политику PowerShell и журнал Windows.");
}
module.exports={stage,refreshLauncher,install,rollback,discoverLegacy,hydrateLegacy,uid,request,elevated,tag};
