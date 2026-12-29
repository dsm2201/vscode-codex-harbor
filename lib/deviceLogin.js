"use strict";

const fs=require("node:fs"),path=require("node:path");
const {switchFile}=require("./transport");
const {samePath}=require("./windows");

const recoverable=issue=>["login","expired","revoked"].includes(issue);

// Only the local, installed Codex CLI talks to the authorization service. Handoff
// never reads the terminal, the code, the browser callback or the credential file.
function terminalOptions(target,extensionRoot,store=path.dirname(path.dirname(switchFile))){
    const account=target?.account;
    if(!target?.local||!target.signInOn||!extensionRoot||!account?.enabled||
        typeof account.email!=="string"||!account.email.trim()||typeof account.id!=="string"||!/^[a-z0-9_-]{1,128}$/i.test(account.id))
        throw Error("Profile unavailable");
    const home=path.join(store,"profiles",account.id);
    const shellPath=path.join(extensionRoot,"bin","windows-x86_64","codex.exe");
    if(!samePath(account.codexHome,home)||!samePath(fs.realpathSync.native(home),home)||
        !fs.statSync(home).isDirectory()||!fs.statSync(shellPath).isFile())throw Error("Invalid profile or CLI path");
    const file=fs.lstatSync(path.join(home,"auth.json"),{throwIfNoEntry:false});
    if(file&&(!file.isFile()||file.nlink!==1))throw Error("Shared or redirected credential store");
    return {name:"Codex · "+target.profile,shellPath,cwd:home,
        shellArgs:["-c",'cli_auth_credentials_store="file"',"login","--device-auth"],
        env:{CODEX_HOME:home,ELECTRON_RUN_AS_NODE:null,OPENAI_API_KEY:null,CODEX_API_KEY:null},
        isTransient:true};
}
module.exports={terminalOptions,recoverable};
