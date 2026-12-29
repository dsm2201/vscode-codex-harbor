"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFile}=require("node:child_process");
const exec=require("node:util").promisify(execFile);
const {load,save}=require("./model");
const {base,collect,account,createPrivate,safeFile,binaryOrSecret}=require("./snapshots");
function explain(error){
    if(error.retryAt)throw Error("GitHub · следующая попытка возможна после "+new Date(error.retryAt).toLocaleString("ru-RU")+".");
    if(error.message==="github-403")throw Error("GitHub отклонил запрос. Проверь разрешения учётной записи.");
    if(error.message==="login")throw Error("Проверь вход в GitHub через Git Credential Manager на этом ПК.");
    throw error;
}
const cfg=()=>path.join(base(),"projects.json");
const read=()=>load(cfg(),[]);
async function install(){
    const file=path.resolve(__dirname,"../scripts/RecoveryTask.ps1");
    try{
        await exec(path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"),
            ["-NoProfile","-NonInteractive","-File",file],{windowsHide:true,timeout:30000});
    }catch{throw Error("Задание Windows не запущено. Проверь доступ к планировщику и Node.js.");}
}
async function onboard(vscode){
    const w=vscode.window;
    const result=await w.showOpenDialog({canSelectFiles:false,canSelectFolders:true,canSelectMany:false,openLabel:"Выбрать локальный проект Git"});
    if(!result||result[0]?.scheme!=="file")return;
    const dir=fs.realpathSync.native(result[0].fsPath);
    if(!fs.existsSync(path.join(dir,".git")))throw Error("Выбери корневую папку проекта Git.");
    if(read().some(p=>p.dir.toLowerCase()===dir.toLowerCase()))throw Error("Для этой папки уже есть резервирование.");
    const git=path.join(process.env.ProgramFiles,"Git","cmd","git.exe");
    const {stdout}=await exec(git,["-c","core.fsmonitor=false","ls-files","-z","--cached","--others","--exclude-standard"],{cwd:dir,windowsHide:true,timeout:18000});
    const options=[];
    for(const f of stdout.split("\0").filter(safeFile)){
        const file=path.join(dir,...f.split("/"));
        const st=await fs.promises.lstat(file).catch(()=>null);
        if(!st?.isFile()||st.nlink!==1||st.size>3*1024*1024||fs.realpathSync.native(file)!==file)continue;
        if(!binaryOrSecret(await fs.promises.readFile(file)))options.push({label:f,picked:true});
        if(options.length>2500)throw Error("Слишком большой проект для этого способа резервирования.");
    }
    if(!options.length)throw Error("В этой папке нет подходящих файлов.");
    const files=await w.showQuickPick(options,{title:"Проверь файлы. Убери секреты и личные данные. Только выбранные пути попадут в GitHub.",canPickMany:true});
    if(!files?.length)return;
    const id=await w.showInputBox({title:"Имя нового приватного репозитория",value:(path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g,"").slice(0,30)||"project")+"-private",
        validateInput:s=>/^[a-z0-9][a-z0-9_-]{1,48}$/.test(s)&&!read().some(p=>p.id===s)?null:"Укажи уникальное имя латиницей"});
    if(!id)return;
    const username=await account().catch(explain);
    const p={id,dir,files:files.map(x=>x.label),anchor:files[0].label,branch:"checkpoints/"+id,repo:username+"/"+id,enabled:true};
    collect(p);
    const ok=await w.showInformationMessage("Создать закрытый "+p.repo+" и сохранять туда выбранные файлы каждые 5 минут?",{modal:true,detail:dir+" · "+p.files.length+" файлов. Проверь, что среди них нет секретов. Рабочие ветки и origin останутся прежними."},"Создать и включить");
    if(!ok||!vscode.workspace.isTrusted)return;
    p.repoId=await createPrivate(id,username).catch(explain);
    save(cfg(),[...read(),p]);
    await install();
    w.showInformationMessage("Handoff · Резервирование запущено. Результат появится в списке проектов.");
}
async function toggle(vscode){
    const pick=await vscode.window.showQuickPick(read().map(p=>({label:p.repo,description:p.enabled?"Включено · нажми для паузы":"Приостановлено · нажми для запуска",detail:p.dir,p})),{title:"Автосохранение на этом ПК"});
    if(!pick)return;
    const list=read(),p=list.find(x=>x.repoId===pick.p.repoId);
    if(!p)return;
    p.enabled=!p.enabled;save(cfg(),list);
    if(p.enabled)await install();
    vscode.window.setStatusBarMessage("Handoff · "+(p.enabled?"Автосохранение включено":"Новые запуски приостановлены"),7000);
}
module.exports={onboard,toggle};
