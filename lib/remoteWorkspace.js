"use strict";
// This runs on the PC owning Codex. The configured SSH peer runs only
// exec-server. The capability itself never goes on the command line.
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const {spawn}=require("node:child_process");
const {fileURLToPath}=require("node:url");
const {load,save,peer}=require("./model");
const {same,valid}=require("./chatProjects");
const {pipeSSH,options,ps64}=require("./transport");
const {digest,requireOK}=require("./moveFiles");
const machine=()=>os.hostname().toLowerCase();
const user=()=>os.userInfo().username.toLowerCase();
const marker=".harbor-ssh";
const stable=(s)=>String(s||"").toLowerCase();
function isAnchor(cwd){return typeof cwd==="string"&&path.basename(path.dirname(cwd)).toLowerCase()===marker;}
function anchorFile(projects,cwd){
    const id=path.basename(cwd);
    requireOK(valid(id)&&projects.roots.some(dir=>same(path.join(dir,marker,id),cwd)),"route");
    return path.join(projects.dir,"ssh",id+".json");
}
function readLink(projects,cwd){
    if(!isAnchor(cwd))return;
    const link=load(anchorFile(projects,cwd),null);
    requireOK(link?.version===1&&same(link.anchor,cwd)&&link.machine&&link.user&&path.isAbsolute(link.cwd)&&!isAnchor(link.cwd),"route");
    return link;
}
function makeLink(projects,link){
    const root=projects.roots[0];
    requireOK(root&&link.machine&&link.user&&path.isAbsolute(link.cwd)&&!isAnchor(link.cwd),"route");
    const parent=path.join(root,marker);
    fs.mkdirSync(parent,{recursive:true});
    requireOK(!fs.lstatSync(parent).isSymbolicLink()&&same(fs.realpathSync.native(parent),parent),"route");
    const anchor=path.join(parent,crypto.randomUUID());
    fs.mkdirSync(anchor);
    const skills=Array.isArray(link.skills)?link.skills.filter(require("./skillRoutes").nameOk).slice(0,12):undefined;
    save(anchorFile(projects,anchor),{version:1,anchor,machine:link.machine,user:link.user,cwd:link.cwd,name:link.name,skills});
    return anchor;
}
function configured(link,dir=__dirname){
    if(dir===__dirname&&!fs.existsSync(path.join(dir,"config.json"))){
        const base=path.join(process.env.APPDATA||os.homedir(),"Code","User","globalStorage","dsm2201.codex-handoff");
        const file=load(path.join(base,"rollback.json"),{})?.file;
        requireOK(file&&same(path.dirname(path.dirname(file)),path.join(base,"versions"))&&path.basename(file).toLowerCase()==="codexhandoff.exe","reverse");
        dir=path.dirname(file);
    }
    const peers=load(path.join(dir,"config.json"),{}).remotes||[];
    const matches=peers.map(p=>peer(p)).filter(p=>p.enabled&&!p.serverKey&&p.machine&&stable(p.machine)===stable(link.machine));
    requireOK(matches.length===1,"reverse");
    return matches[0];
}
function remoteCommand(params){
    const data=Buffer.from(JSON.stringify(params)).toString("base64");
    const command=[
        "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
        "$d=Join-Path $env:USERPROFILE '.vscode\\extensions'",
        "$e=@((Get-Content -LiteralPath (Join-Path $d 'extensions.json') -Raw -Encoding UTF8|ConvertFrom-Json)|Where-Object {$_.identifier.id -eq 'dsm2201.codex-handoff'})",
        "if($e.Count -ne 1 -or $e[0].relativeLocation -notmatch '^dsm2201\\.codex-handoff-\\d+\\.\\d+\\.\\d+$'){exit 1}",
        "$script=Join-Path $d ($e[0].relativeLocation+'\\lib\\remoteWorkspace.js')",
        "if(!(Test-Path -LiteralPath $script -PathType Leaf)){exit 2}",
        "& node.exe $script --serve "+data
    ].join(";");
    return "powershell.exe -NoProfile -NonInteractive -EncodedCommand "+ps64(command);
}
function tunnelTransport(p,dir,env,exists){
    requireOK(!p.serverKey,"reverse");
    return {exe:pipeSSH(p,env,exists),args:options(p,dir)};
}
async function tunnel(link,dir=__dirname,build=remoteCommand){
    const p=configured(link,dir);
    const {exe,args}=tunnelTransport(p,dir);
    const command=build({machine:link.machine,user:link.user,cwd:link.cwd,protocol:1});
    const child=spawn(exe,[...args,command],{windowsHide:true,stdio:["pipe","pipe","ignore"]});
    return require("./executorSocket").adapter(child);
}
function serve(encoded){
    const o=JSON.parse(Buffer.from(encoded,"base64").toString("utf8"));
    requireOK(stable(o.machine)===machine()&&stable(o.user)===user()&&o.protocol===1,"peer");
    const projects=new (require("./chatProjects").ChatProjects)(os.homedir());
    requireOK(projects.allowed(o.cwd)&&!projects.isNeutral(o.cwd),"project");
    const exe=require("./codexInstall").cliPath();
    requireOK(exe,"cli");
    const {serveStdio}=require("./executorSocket");
    serveStdio(spawn(exe,["exec-server","--listen","stdio"],{cwd:o.cwd,windowsHide:true,stdio:["pipe","pipe","ignore"]}));
}
class Environments{
    constructor(owner,open=tunnel){this.owner=owner;this.open=open;this.sessions=new Map();this.enabled=false;}
    async connect(link){
        const engine=this.owner.runtime?.current;
        const key=digest(JSON.stringify([link.machine,link.user,link.cwd]));
        let item=this.sessions.get(key);
        if(!item||item.engine!==engine||item.session&&!item.session.alive){
            item?.session?.stop();
            const next={engine};
            this.sessions.set(key,next);item=next;
            next.ready=(async()=>{
                const s=next.session=await this.open(link);
                try{
                    requireOK(next===this.sessions.get(key)&&engine===this.owner.runtime?.current,"engine");
                    this.enabled=true;
                    await this.owner.call("environment/add",{environmentId:s.id,execServerUrl:s.url,authBearerToken:s.token,connectTimeoutMs:5500});
                    return s;
                }catch(e){s.stop();throw e;}
            })();
        }
        try{
            const session=await item.ready;
            const environmentId=session.id;
            const info=await this.owner.call("environment/info",{environmentId});
            const status=await this.owner.call("environment/status",{environmentId});
            requireOK(engine===this.owner.runtime?.current&&session.alive&&status.status==="ready"&&
                info.cwd&&same(fileURLToPath(info.cwd),link.cwd),"tunnel");
            return [{environmentId,cwd:link.cwd,runtimeWorkspaceRoots:[link.cwd]}];
        }catch(e){
            if(this.sessions.get(key)===item&&!item.session?.alive)this.sessions.delete(key);
            throw Error("tunnel");
        }
    }
    close(){for(const item of this.sessions.values())item.session?.stop();this.sessions.clear();this.enabled=false;}
}
if(require.main===module&&process.argv[2]==="--serve")try{serve(process.argv[3]);}catch{process.exitCode=1;}
module.exports={machine,user,isAnchor,readLink,makeLink,configured,tunnelTransport,tunnel,serve,remoteCommand,Environments};
