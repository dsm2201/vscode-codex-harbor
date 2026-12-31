"use strict";
const path=require("node:path"),fs=require("node:fs");
const {size,block,nameOK,hash}=require("./exchange");
const {safeFile}=require("./skillRoutes");
function check(value){if(!value)throw Error("Передача не подтверждена. Сверьте папку обмена перед повтором.");}
async function upload(call,name,data){
    const digest=hash(data);
    let r=await call({op:"begin",name,bytes:data.length,digest});
    check(r.token&&r.block===block);
    const token=r.token;
    for(let offset=0;offset<data.length;offset+=block){
        const part=data.subarray(offset,offset+block);
        r=await call({op:"append",offset,token,part:part.toString("base64")});
        check(r.offset===offset+part.length);
    }
    check(r.digest===digest);
    return r.file;
}
async function download(call,{name,bytes}){
    check(nameOK(name)&&Number.isSafeInteger(bytes)&&bytes>0&&bytes<=size);
    const parts=[];
    let digest;
    for(let offset=0;offset<bytes;offset+=block){
        const r=await call({op:"read",name,offset});
        if(!offset)digest=r.digest;
        const data=Buffer.from(r.part,"base64");
        check(data.length===Math.min(block,bytes-offset)&&r.bytes===bytes);
        parts.push(data);
    }
    const file=Buffer.concat(parts);
    check(digest===hash(file));return file;
}
async function show(vscode,catalog,spec,t,live){
    const {window,Uri}=vscode;
    await catalog.read(spec,async rpc=>{
        const call=p=>{check(live());return rpc("handoff/exchange",{...p,threadId:t.id});};
        const {thread}=await rpc("thread/read",{threadId:t.id,includeTurns:false});
        check(thread?.id===t.id&&!thread.archived&&thread.cwd===t.cwd);
        const {files,dir}=await call({op:"list"});
        const choice=await window.showQuickPick([{label:"$(cloud-upload) Отправить с этого компьютера",send:true},
            {label:"$(copy) Копировать путь к папке обмена на ПК чата",copy:true,detail:dir},
            ...files.filter(f=>nameOK(f.name)).map(file=>({file,label:"$(cloud-download) "+file.name,description:file.bytes+" Б"}))],
            {title:"Файлы чата · "+spec.name,placeHolder:"Только папка обмена · до 16 МиБ на файл"});
        if(!choice||!live())return;
        if(choice.copy)return vscode.env.clipboard.writeText(dir);
        if(choice.send){
            const [file]=await window.showOpenDialog({canSelectMany:false,canSelectFiles:true,openLabel:"Передать на "+spec.name})||[];
            if(!file)return;
            const name=path.basename(file.fsPath);
            if(file.scheme!=="file"||!safeFile(file.fsPath,size)||!nameOK(name))throw Error("Выберите обычный документ до 16 МиБ.");
            const saved=await upload(call,name,fs.readFileSync(file.fsPath));
            if(live()&&await window.showInformationMessage("Файл сохранён на "+spec.name,"Копировать путь")==="Копировать путь")
                await vscode.env.clipboard.writeText(saved);
        }else{
            const file=await window.showSaveDialog({defaultUri:Uri.file(path.join(require("node:os").homedir(),choice.file.name)),saveLabel:"Сохранить копию"});
            if(!file||file.scheme!=="file")return;
            if(fs.existsSync(file.fsPath))throw Error("Укажите новое имя файла.");
            const data=await download(call,choice.file);
            check(live());
            fs.writeFileSync(file.fsPath,data,{flag:"wx",mode:0o600});
            void window.showInformationMessage("Копия сохранена.");
        }
    });
}
module.exports={show,upload,download};
