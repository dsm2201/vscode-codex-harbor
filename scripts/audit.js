"use strict";
// Check the tracked sources and the actual VSIX before signing a release.
// Review new sources manually as well. This is a guard against accidental inclusion.
const path=require("node:path"),fs=require("node:fs"),{execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const cwd=path.resolve(__dirname,".."),opts={cwd,windowsHide:true,maxBuffer:32*1024*1024};
const tracked=execFileSync("git",["ls-files","-z"],opts).toString().split("\0").filter(Boolean);
const vsix=path.join(cwd,"release","codex-handoff-"+require("../package.json").version+".vsix");
const tar=(...args)=>execFileSync("tar.exe",args,opts);
const files=tar("-tf",vsix).toString().trim().split(/\r?\n/);
const forbidden=/(?:^|\/)(?:\.git|\.env(?:\..*)?|\.codex|\.ssh|\.agents|node_modules|accounts\.json|auth\.json|settings\.json|PROJECT_CONTEXT\.md|AGENTS\.md|\.share-codex-skills|logs?|history|memories|sessions|runtime|peers\.txt|credentials)(?:\/|$)|\.(?:pfx|p12|key|pem|log|jsonl|sqlite\d*|db|rdp|zip|vsix|sig)$/i;
for(const name of [...files,...tracked]){
    if(forbidden.test(name)||name.includes("..")||path.isAbsolute(name))throw Error("Unexpected file "+name);
}
for(const name of files){
    if(name.endsWith(".exe"))assert.match(name,/^extension\/(?:assets\/(?:CodexHandoff|HandoffRelay|HandoffDesktop|HandoffView|WindowDock|SnapshotHost|HarborTray)|profiles\/bin\/windows-x64\/codex-account-profiles)\.exe$/);
}
for(const file of ["readme.md","changelog.md","THIRD_PARTY.md","assets/harbor.png","lib/harbor.js","lib/releases.js","lib/release-key.json","ui/harbor.html",
    "assets/HarborTray.exe","lib/background.js","lib/standalone.js","lib/mobileProxy.js","lib/mobileSnapshot.js",
    "lib/storage.js","lib/storageAgent.js","lib/storageFiles.js","lib/storageWindows.js","lib/storagePanel.js","lib/storageInsights.js",
    "ui/health.html","ui/health.js","ui/health.css","ui/health.storage.js",
    "lib/exchange.js","lib/chatFiles.js","lib/outcomes.js","lib/deskFeed.js","lib/mobile.js","lib/mobileTrust.js","lib/mobilePush.js","lib/pushBundle.js","lib/pushBundle.LICENSE",
    "desk/public/sw.js","desk/public/manifest.webmanifest","desk/public/mobile.js","desk/public/speech.js","desk/public/harbor-192.png","desk/public/harbor-512.png",
    "lib/deskVoice.js","desk/voice.js","desk/public/call.js","desk/public/call.css",
    "lib/windowUpdate.js","lib/mobileUpdates.js","lib/chatDirectory.js","lib/chatSpecialists.js","lib/officeVoice.js","lib/welcomeAudio.js","lib/welcome.wav","lib/voiceDispatch.js","lib/callGraph.js","desk/public/callStage.js",
    "lib/callLog.js","lib/office.js","lib/personalMemory.js","lib/memorySpecialist.js","lib/memoryTopic.js","lib/officePanel.js","lib/googleSetup.js","lib/finance.js",
    "lib/modelPolicy.js","lib/specialistCard.js","lib/officeAdvisor.js","lib/advisorRunner.js","lib/skillReader.js","lib/skillReaderBundle.js",
    "lib/knowledgeVault.js","lib/knowledgeSource.js","lib/knowledgeIndex.js","lib/knowledgeWorker.js","lib/knowledgeMap.js","lib/knowledgeSetup.js","lib/obsidianView.js",
    "desk/public/dialogue.js","desk/public/knowledge.js","desk/public/orbit.js",
    "desk/public/office.js","desk/public/officeTalk.js","desk/public/shortcuts.js","desk/public/office.css","desk/public/money.js",
    "lib/executorSocket.js","lib/ws/LICENSE","lib/ws/index.js","lib/ws/lib/websocket-server.js",
    "lib/rpcLines.js","lib/ownerUpgrade.js","lib/ownerStatus.js","lib/mobileWorkers.js","profiles/bin/rpc-lines.js","profiles/bin/atomic-json.js",
    "lib/skillRoutes.js","skills/lib/knowledge.js","skills/lib/automation.js","skills/lib/preferences.js","skills/lib/projectSkills.js",
    "skills/lib/discovery.js","skills/lib/feedback.js","skills/lib/native.js","skills/lib/catalog.js",
    "skills/lib/feed.js","skills/lib/recommend.js","skills/lib/subscriptions.js",
    "skills/lib/control.js","skills/lib/devSync.js","skills/lib/compare.js","skills/lib/mesh.js","skills/lib/store.js","skills/ui/style.css","skills/ui/index.html",
    "lib/moveHost.js","lib/moveHistory.js","lib/moveFiles.js","lib/moveCoordinator.js","lib/remoteWorkspace.js","lib/taskBoard.js","ui/tasks.js","ui/tasks.css","ui/tasks.html",
    "lib/deskHome.js","lib/archiveMemory.js","lib/compaction.js","lib/threadHistory.js","lib/versionReader.js","lib/sessionUsage.js","ui/desk.home.js","ui/desk.home.css","ui/desk.home.html","assets/WindowDock.exe",
    "scripts/Start-WindowDock.ps1","scripts/Install-WindowDock.ps1","scripts/Fit-Desk.ps1","scripts/RecoveryTask.ps1","assets/SnapshotHost.exe",
    "profiles/LICENSE","assets/qrcode.LICENSE","skills/extension.js","skills/ui/panel.js","profiles/dist/extension.js","profiles/bin/codex-account-profiles","profiles/bin/windows-x64/codex-account-profiles.exe"]){
    assert.ok(files.includes("extension/"+file),"Missing "+file);
}
const welcome=tar("-xOf",vsix,"extension/lib/welcome.wav");
assert.ok(welcome.equals(fs.readFileSync(path.join(cwd,"lib/welcome.wav"))),"Greeting changed during packaging");
assert.equal(welcome.toString("ascii",0,4),"RIFF");
assert.equal(welcome.toString("ascii",8,12),"WAVE");
assert.equal(welcome.readUInt32LE(40),welcome.length-44);
const signals=[
    /-----BEGIN [\w ]*PRIVATE KEY-----/,
    /(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[A-Za-z0-9_-]{26,}/,
    /\b(?:eyJ[A-Za-z0-9_-]{18,}\.){2}[A-Za-z0-9_-]{10,}/,
    /\b(?:DESKTOP|LAPTOP)-[A-Z0-9]{7}\b/,
    /[\\/]Users[\\/]+[^"\\/\s]{2,40}[\\/]+AppData[\\/]+Roaming[\\/]+Code[\\/]+User[\\/]+globalStorage/i,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i
];
function scan(data,file){
    for(const [i,s] of signals.entries())if(s.test(data))throw Error("Review pattern "+i+" in "+file);
}
for(const file of tracked){
    if(fs.lstatSync(path.join(cwd,file)).isSymbolicLink())throw Error("Unexpected symlink "+file);
    if(!file.endsWith(".png"))scan(fs.readFileSync(path.join(cwd,file),"utf8"),file);
}
const bytes=tar("-xOf",vsix);
scan(bytes.toString("utf8"),"VSIX");
scan(bytes.toString("utf16le"),"VSIX");
scan(bytes.subarray(1).toString("utf16le"),"VSIX");
console.log("Inspected",tracked.length,"tracked files and",files.length,"VSIX entries");
