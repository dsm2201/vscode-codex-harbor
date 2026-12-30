"use strict";
const fs=require("node:fs"),path=require("node:path");

// On Windows github.auth is shared across VS Code profiles. --user-data-dir
// alone gives a test a different encryption key but the real session store.
function isolatedCode(root,profile="data",parent=process.env){
    root=path.resolve(root);
    if(!/^(?:handoff-isolated|harbor-ui)-[\w-]+$/.test(path.basename(root))||!["data","user"].includes(profile))
        throw Error("Expected a disposable VS Code profile");
    const shared=path.join(root,"shared"),user=path.join(root,profile),extensions=path.join(root,"extensions");
    for(const dir of [root,shared,path.join(shared,"sharedStorage"),user,extensions]){
        const stat=fs.lstatSync(dir,{throwIfNoEntry:false});
        if((!stat&&dir===root)||(stat&&(!stat.isDirectory()||stat.isSymbolicLink())))
            throw Error("Expected a real directory in the temporary VS Code profile");
    }
    const editor=path.join(parent.LOCALAPPDATA,"Programs","Microsoft VS Code","Code.exe");
    const env={};
    for(const [k,v] of Object.entries(parent)){
        if(/^(?:VSCODE_|CODEX_|ELECTRON_RUN_AS_NODE$|HOME$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|HOMEDRIVE$|HOMEPATH$|GH_TOKEN$|GITHUB_TOKEN$)/i.test(k))continue;
        env[k]=v;
    }
    for(const key of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA"])env[key]=root;
    if(process.platform==="win32"){
        env.HOMEDRIVE=path.parse(root).root.slice(0,-1);
        env.HOMEPATH=root.slice(env.HOMEDRIVE.length);
    }
    const flags=["--user-data-dir",user,"--extensions-dir",extensions,
        "--shared-data-dir",shared,"--use-inmemory-secretstorage"];
    return {editor,env,flags,user,extensions,shared};
}
module.exports={isolatedCode};
