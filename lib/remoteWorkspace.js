"use strict";
// This runs on the PC owning Codex. The configured SSH peer runs only
// exec-server. The capability itself never goes on the command line.
const path=require("node:path"),fs=require("node:fs"),os=require("node:os"),net=require("node:net");
const {spawn}=require("node:child_process"),crypto=require("node:crypto");
const {fileURLToPath}=require("node:url");
const {load,save,peer}=require("./model");
const {same,valid}=require("./chatProjects");
const {sshExe,options,ps64}=require("./transport");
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
    save(anchorFile(projects,anchor),{version:1,anchor,machine:link.machine,user:link.user,cwd:link.cwd,name:link.name});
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
function port(){
    return new Promise((ok,no)=>{
        const server=net.createServer();
        server.on("error",no);
        server.listen(0,"127.0.0.1",()=>{const n=server.address().port;server.close(()=>ok(n));});
    });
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
async function tunnel(link,dir=__dirname,build=remoteCommand){
    const p=configured(link,dir);
    const local=await port(),remote=crypto.randomInt(32000,60000);
    const token=crypto.randomBytes(32).toString("hex");
    const params={machine:link.machine,user:link.user,cwd:link.cwd,port:remote,hash:digest(token)};
    const flags=options(p,dir);
    const i=flags.indexOf("ClearAllForwardings=yes");
    requireOK(i>0&&flags[i-1]==="-o","reverse");flags.splice(i-1,2);
    const child=spawn(sshExe,["-o","ExitOnForwardFailure=yes","-L","127.0.0.1:"+local+":127.0.0.1:"+remote,...flags,build(params)],
        {windowsHide:true,stdio:["pipe","pipe","ignore"]});
    const id="harbor-"+crypto.randomBytes(12).toString("hex");
    const session={id,token,url:"ws://127.0.0.1:"+local,child,alive:true};
    const stop=()=>{
        if(!session.alive)return;
        session.alive=false;clearInterval(timer);child.stdin.end();
        setTimeout(()=>{if(child.exitCode==null&&child.signalCode==null)child.kill();},1500).unref();
    };
    session.stop=stop;
    const timer=setInterval(()=>{if(child.stdin.writable)child.stdin.write("keep\n");},15000).unref();
    child.stdin.on("error",stop);child.stdout.on("error",stop);
    child.once("exit",stop);child.once("error",stop);
    await new Promise((ok,no)=>{
        const deadline=setTimeout(fail,18000);let line="";
        function fail(){clearTimeout(deadline);stop();no(Error("tunnel"));}
        child.once("error",fail);child.once("exit",fail);
        child.stdout.setEncoding("utf8").on("data",chunk=>{
            line+=chunk;
            if(line.length>128)return fail();
            if(!line.includes("\n"))return;
            if(line.trim()!=="HARBOR_EXEC_READY")return fail();
            clearTimeout(deadline);child.removeListener("error",fail);child.removeListener("exit",fail);
            child.stdout.removeAllListeners("data");child.stdout.resume();ok();
        });
    });
    return session;
}
// Sole entry point used by the SSH peer. Never accept a command, binary or
// network address from the request. Stop even on an unclean client exit.
function serve(encoded){
    const o=JSON.parse(Buffer.from(encoded,"base64").toString("utf8"));
    requireOK(stable(o.machine)===machine()&&stable(o.user)===user()&&Number.isInteger(o.port)&&o.port>=32000&&o.port<60000&&
        /^[a-f0-9]{64}$/.test(o.hash),"peer");
    const projects=new (require("./chatProjects").ChatProjects)(os.homedir());
    requireOK(projects.allowed(o.cwd)&&!projects.isNeutral(o.cwd),"project");
    const exe=require("./codexInstall").cliPath();
    requireOK(exe,"cli");
    const url="ws://127.0.0.1:"+o.port;
    const child=spawn(exe,["exec-server","--listen",url,"--ws-auth","capability-token","--ws-token-sha256",o.hash],
        {cwd:o.cwd,windowsHide:true,stdio:["pipe","pipe","ignore"]});
    let last=Date.now(),ready=false;
    const close=()=>{if(child.exitCode==null)child.kill();};
    child.stdout.on("data",data=>{
        if(!ready&&String(data).trim()===url){ready=true;process.stdout.write("HARBOR_EXEC_READY\n");}
    });
    process.stdin.resume();process.stdin.on("data",()=>{last=Date.now();});
    process.stdin.on("end",close);process.stdin.on("error",close);process.stdout.on("error",close);
    setInterval(()=>{if(Date.now()-last>65000)close();},5000).unref();
    process.on("exit",close);
    child.on("exit",()=>process.exit(0));child.on("error",()=>process.exit(1));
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
module.exports={machine,user,isAnchor,readLink,makeLink,configured,tunnel,serve,remoteCommand,Environments};
