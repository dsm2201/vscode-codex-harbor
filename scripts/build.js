"use strict";
const path=require("node:path"),fs=require("node:fs"),{execFileSync}=require("node:child_process");
const cwd=path.resolve(__dirname,"..");
const opts={stdio:"inherit",cwd,windowsHide:true};
const vsce=process.env.VSCE_JS ||require.resolve("@vscode/vsce/vsce");
fs.mkdirSync(path.join(cwd,"assets"),{recursive:true});
fs.mkdirSync(path.join(cwd,"release"),{recursive:true});
// Even old versions copy lib/ in full when staging the next background server.
require("esbuild").buildSync({entryPoints:[path.join(cwd,"lib/skillReader.js")],bundle:true,
    platform:"node",target:"node20",format:"cjs",outfile:path.join(cwd,"lib/skillReaderBundle.js")});
require("esbuild").buildSync({entryPoints:[require.resolve("@block65/webcrypto-web-push")],bundle:true,
    platform:"node",target:"node20",format:"cjs",outfile:path.join(cwd,"lib/pushBundle.js")});
fs.writeFileSync(path.join(cwd,"lib/pushBundle.LICENSE"),[
    "@block65/webcrypto-web-push/LICENSE.md","uint8array-extras/license"
].map(file=>fs.readFileSync(path.join(cwd,"node_modules",file),"utf8")).join("\n\n"));
const ws=path.dirname(require.resolve("ws"));
fs.mkdirSync(path.join(cwd,"lib/ws/lib"),{recursive:true});
for(const name of require("../lib/executorSocket").files)
    fs.copyFileSync(path.join(ws,name),path.join(cwd,"lib/ws",name));
execFileSync(path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),["/nologo","/optimize+","/target:exe","/reference:System.Management.dll","/out:assets\\CodexHandoff.exe","scripts\\MeshLauncher.cs"],opts);
for(const name of ["HandoffRelay","HandoffDesktop","HandoffView","WindowDock","SnapshotHost","HarborTray"]){
    execFileSync(path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319","csc.exe"),
        ["/nologo","/optimize+","/target:"+(name==="HandoffRelay"?"exe":"winexe"),"/out:assets\\"+name+".exe","scripts\\"+name+".cs",
            ...(name==="WindowDock"?["scripts\\DeskFit.cs"]:[]),"/reference:System.Management.dll",...(name==="HarborTray"?["scripts\\MobileProxy.cs","/reference:System.Security.dll","/reference:Microsoft.CSharp.dll"]:[]),...(name==="HandoffRelay"?["scripts\\SessionWatch.cs"]:["HandoffView","WindowDock","HarborTray"].includes(name)?["/reference:System.Drawing.dll","/reference:System.Windows.Forms.dll","/codepage:65001"]:[])],opts);
}
for(const f of ["Preview.cmd","Preview.ps1"])fs.writeFileSync(path.join(cwd,"release",f),fs.readFileSync(path.join(cwd,"scripts",f),"utf8").replaceAll("@version@",require("../package.json").version));
execFileSync(process.execPath,[vsce,"package","--no-dependencies","--allow-missing-repository","--skip-license","--out","release/codex-handoff-"+require("../package.json").version+".vsix"],opts);
