"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFile}=require("node:child_process");
function peerNames(peers){
    if(peers.length!==2||new Set(peers.map(p=>p.toLowerCase())).size!==2||
        peers.some(p=>!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(p)||/^localhost$/i.test(p)))throw Error("Проверь два имени профилей RDP.");
    return peers.join(",");
}
function launch(){
    const dir=path.join(process.env.LOCALAPPDATA,"CodexHandoff","WindowDock");
    const config=path.join(dir,"peers.txt");
    if(!fs.existsSync(config))throw Error("Сначала выполни scripts/Install-WindowDock.ps1 с параметром -Peers pc-a,pc-b.");
    const host=peerNames(fs.readFileSync(config,"utf8").trim().split(/\r?\n/));
    const ps=path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
    return new Promise((ok,fail)=>execFile(ps,["-NoLogo","-NoProfile","-NonInteractive","-WindowStyle","Hidden","-File",
        path.join(__dirname,"../scripts/Install-WindowDock.ps1"),"-Peers",host,"-Launch"],{windowsHide:true},
        e=>e?fail(Error("Не удалось запустить WindowDock. Проверь профили RDP и ярлык.")):ok()));
}
// A one-way, content-free signal from the local shortcut or the RDP guest.
// Ignore the preceding launch, partial writes and repeated fit attempts.
function watchLaunch(show,file=path.join(process.env.LOCALAPPDATA,"CodexHandoff","WindowDock","show-chats.id")){
    function read(){
        try{
            const s=fs.statSync(file);
            if(!s.isFile()||s.size>40||Math.abs(Date.now()-s.mtimeMs)>120000)return;
            const id=fs.readFileSync(file,"ascii").trim();
            if(/^[a-f0-9]{32}$/.test(id))return id;
        }catch{}
    }
    let last=read();
    const changed=()=>{
        const id=read();
        if(!id||last===id)return;
        last=id;show();
    };
    fs.watchFile(file,{interval:500,persistent:false},changed);
    return {dispose:()=>fs.unwatchFile(file,changed)};
}
module.exports={peerNames,launch,watchLaunch};
