"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {execFile}=require("node:child_process");
const extensions=()=>path.join(os.homedir(),".vscode","extensions");
const folder=/^openai\.chatgpt-(\d+(?:\.\d+)+)(?:-win32-x64)?$/i;
const bin=root=>path.join(root,"bin","windows-x86_64","codex.exe");
const files=["codex.exe","codex-code-mode-host.exe","codex-command-runner.exe","codex-windows-sandbox-setup.exe","rg.exe"];
function inspect(exe){
    const root=path.dirname(path.dirname(path.dirname(exe)));
    const version=folder.exec(path.basename(root))?.[1]||"unknown";
    const stamps=[],missing=[];
    for(const name of files){
        try{
            const s=fs.statSync(path.join(path.dirname(exe),name));
            if(!s.isFile()||!s.size)throw Error();
            stamps.push([name,s.ino,s.size,s.mtimeMs]);
        }catch{missing.push(name);}
    }
    return {exe,version,missing,identity:JSON.stringify([path.resolve(exe).toLowerCase(),stamps])};
}
// HANDOFF_CODEX and config.extensionRoot are hints from another process. A
// previous directory often survives an update. Prefer VS Code's current entry.
function resolveCodex(hint,dir=extensions()){
    if(hint&&path.isAbsolute(hint)){
        const root=path.dirname(path.dirname(path.dirname(hint)));
        if(folder.test(path.basename(root))&&fs.existsSync(path.join(path.dirname(root),"extensions.json")))
            dir=path.dirname(root);
    }
    let entries;
    try{
        entries=JSON.parse(fs.readFileSync(path.join(dir,"extensions.json"),"utf8"))
            .filter(x=>x.identifier?.id?.toLowerCase()==="openai.chatgpt")
            .map(x=>x.relativeLocation).filter(x=>typeof x==="string"&&folder.test(x));
    }catch{}
    if(!entries?.length){
        try{
            let obsolete={};
            try{obsolete=JSON.parse(fs.readFileSync(path.join(dir,".obsolete"),"utf8"));}catch{}
            entries=fs.readdirSync(dir).filter(name=>folder.test(name)&&!obsolete[name]);
        }catch{entries=[];}
    }
    const candidates=entries.sort((a,b)=>b.localeCompare(a,"en",{numeric:true})).map(name=>bin(path.join(dir,name)));
    if(!candidates.length&&hint&&path.isAbsolute(hint)&&path.basename(hint).toLowerCase()==="codex.exe")candidates.push(hint);
    return candidates.map(inspect).find(c=>!c.missing.length);
}
function cliPath(root){
    return resolveCodex(root&&bin(root))?.exe;
}
function cliVersion(exe){
    return new Promise(resolve=>execFile(exe,["--version"],{windowsHide:true,timeout:4000,maxBuffer:4096},
        (error,out)=>resolve(!error&&/^codex-cli ([0-9][a-zA-Z0-9.+-]{0,80})\s*$/.exec(out)?.[1]||"unknown")));
}
module.exports={inspect,resolveCodex,cliPath,cliVersion};
