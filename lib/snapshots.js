"use strict";
// This program runs in a separate process, from a trusted installation.
// Never stage the working tree, use its origin, run filters or execute hooks.
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {spawnSync}=require("node:child_process");
const {createHash}=require("node:crypto");
const {pace,response,gitFailure}=require("./githubPace");
const {save,load}=require("./model");
const base=()=>path.join(process.env.LOCALAPPDATA||os.homedir(),"CodexHandoff","Recovery");
const id=/^[a-z0-9][a-z0-9_-]{0,50}$/;
const gh=/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i;
function run(cwd,args,input,timeout=30000){
    const env={...process.env};
    for(const k of Object.keys(env))if(/^GIT_|^SSH_ASKPASS/i.test(k))delete env[k];
    Object.assign(env,{GIT_TERMINAL_PROMPT:"0",GCM_INTERACTIVE:"never",GIT_SSH_COMMAND:"ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -o ForwardAgent=no"});
    const git=process.platform==="win32"?path.join(process.env.ProgramFiles,"Git","cmd","git.exe"):"git";
    const r=spawnSync(git,["-c","core.hooksPath="+(process.platform==="win32"?"NUL":"/dev/null"),"-c","protocol.file.allow=never",...args],
        {cwd,env,input,windowsHide:true,maxBuffer:16*1024*1024,timeout});
    if(r.status!==0&&(args.includes("push")||args.includes("ls-remote")))gitFailure(r.stderr);
    if(r.error||r.status!==0)throw Error(r.error?.code==="ETIMEDOUT"?"timeout":"git-"+args[0]);
    return r.stdout.toString().trim();
}
function safeFile(f){
    return typeof f==="string"&&f.length<=240&&f.split("/").every(x=>/^[\p{L}\d_. -]+$/u.test(x)&&!/[. ]$/.test(x)&&
        !/^(?:\.env|\.git$|\.github$|\.ssh$|\.codex$|\.handoff$|node_modules$|.*(?:password|private[-_]?key|secrets?|credentials?|\.token)|(?:auth|accounts|config|settings|environment|selection|rollback|devices|runtime|connection)\.json$)/i.test(x))&&
        /\.(?:js|jsx|mjs|cjs|ts|tsx|cs|py|go|rs|md|html|css|svg|vbs|cmd|ps1|json|license|gitignore|gitattributes|vscodeignore)$/i.test(f);
}
function binaryOrSecret(buf){
    const t=buf.toString("utf8");
    return t.includes("\0")||t.includes("\uFFFD")||/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[a-zA-Z0-9]{24,}|sk-[a-zA-Z0-9_-]{24,}|AKIA[A-Z0-9]{16}|https?:\/\/[^/\s@]+:[^/\s@]+@|(?:пароль|password|api[_-]?key|access[_-]?token|client[_-]?secret)\s*['"]?\s*[:=]\s*['"][a-z0-9_./!+@#$%=-]{6,}['"]/i.test(t);
}
function discover(dir,roots=[]){
    const files=[];
    for(const root of roots){
        if(!/^(?:[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*)?$/.test(root))throw Error("scope");
        const folder=path.join(dir,root);
        if(!fs.existsSync(folder))continue;
        if(fs.realpathSync.native(folder)!==folder)throw Error("link");
        for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
            const f=root?root+"/"+entry.name:entry.name;
            if(entry.isFile()&&safeFile(f)&&/\.(?:[mc]?jsx?|tsx?|cs|html|css|py|go|rs|ps1)$/i.test(f))files.push(f);
        }
    }
    return files;
}
function collect(project){
    if(!Array.isArray(project.files)||!project.files.length||project.files.length>2500)throw Error("manifest");
    const dir=fs.realpathSync.native(project.dir);
    const entries=[],hash=createHash("sha256");let bytes=0;
    const files=[...new Set([...project.files,...discover(dir,project.sourceRoots)])];
    if(files.length>2500)throw Error("manifest");
    for(const f of files.sort()){
        if(!safeFile(f))throw Error("file-policy");
        const file=path.join(dir,...f.split("/"));
        const st=fs.lstatSync(file,{throwIfNoEntry:false});
        if(!st)continue;
        if(!st.isFile()||st.nlink>1||st.size>3*1024*1024||(bytes+=st.size)>32*1024*1024||
            fs.realpathSync.native(file)!==file)throw Error("file-check");
        const b=fs.readFileSync(file);
        if(b.length!==st.size||binaryOrSecret(b)&&project.reviewed?.[f]!==createHash("sha256").update(b).digest("hex"))throw Error("content-check");
        hash.update(f+"\0"+b.length+"\0").update(b);entries.push([f,b]);
    }
    if(!entries.length||!entries.some(([f])=>f===project.anchor))throw Error("missing-root");
    return {entries,digest:hash.digest("hex")};
}
function snapshot(home,p,state,now=Date.now()){
    const {entries,digest}=collect(p);
    const dir=path.join(home,"objects.git");
    if(!fs.existsSync(path.join(dir,"HEAD")))run(home,["init","--bare","--initial-branch="+p.branch,dir]);
    const ref="refs/heads/"+p.branch;
    const prev=run(dir,["for-each-ref","--format=%(objectname)",ref]);
    if(prev&&prev===state.commit&&state.digest===digest)return state;
    const msg="Snapshot "+p.id+" "+new Date(now).toISOString();
    const parts=[Buffer.from("commit "+ref+"\ncommitter Handoff <handoff@localhost> "+Math.floor(now/1000)+" +0000\ndata "+Buffer.byteLength(msg)+"\n"+msg+"\n"+(prev?"from "+prev+"\n":"")+"deleteall\n")];
    for(const [f,b] of entries)parts.push(Buffer.from("M 100644 inline "+f+"\ndata "+b.length+"\n"),b,Buffer.from("\n"));
    parts.push(Buffer.from("\ndone\n"));
    run(dir,["fast-import","--quiet","--done"],Buffer.concat(parts));
    const commit=run(dir,["rev-parse","--verify",ref]);
    return {...state,commit,digest,saved:now,files:entries.length};
}
async function github(uri,username,body){
    // Use the OS Git helper in memory. Never put its result in a log, argument, URL or file.
    if(username&&!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(username))throw Error("login");
    return pace(base(),body?"create":"read",async pause=>{
    const login=run(base(),["credential","fill"],"protocol=https\nhost=github.com\n"+(username?"username="+username+"\n":"")+"\n",12000);
    const token=login.match(/^password=(.+)$/m)?.[1];
    if(!token)throw Error("login");
    const r=await fetch("https://api.github.com/"+uri,{method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,
        headers:{"User-Agent":"Handoff-Backup","Content-Type":"application/json",Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(12000)});
    if(!r.ok){
        const msg=await r.json().then(data=>String(data?.message||"").slice(0,1000),()=>"");
        response(r.status,r.headers,msg);
        throw Error("github-"+r.status);
    }
    pause(response(r.status,r.headers));
    return r.json();
    });
}
async function account(){
    fs.mkdirSync(base(),{recursive:true});
    return (await github("user")).login;
}
async function createPrivate(name,username){
    if(!/^[a-z0-9][a-z0-9_-]{1,48}$/.test(name))throw Error("name");
    const info=await github("user/repos",username,{name,private:true,has_issues:false,has_projects:false,has_wiki:false});
    if(info.private!==true||info.full_name!==username+"/"+name||!Number.isSafeInteger(info.id))throw Error("not-private");
    return info.id;
}
async function privateRepo(p){
    check(p);
    const info=await github("repos/"+p.repo,p.repo.split("/")[0]);
    if(info.private!==true||info.id!==p.repoId||info.full_name!==p.repo||info.archived||!info.permissions?.push)throw Error("not-private");
}
async function publish(home,p,commit,recheck){
    await privateRepo(p);
    const dir=path.join(home,"objects.git"),url="https://github.com/"+p.repo+".git",ref="refs/heads/"+p.branch;
    if(run(dir,["ls-remote","--get-url",url])!==url)throw Error("redirect");
    const remote=()=>pace(base(),"verify",()=>run(dir,["-c","http.followRedirects=false","ls-remote",url,ref]).split(/\s/)[0]);
    if(recheck&&await remote()===commit)return;
    await pace(base(),"push",()=>run(dir,["-c","http.followRedirects=false","push","--porcelain",url,commit+":"+ref],null,65000));
    if(await remote()!==commit)throw Error("verify");
}
function check(p){
    if(!id.test(p.id)||!gh.test(p.repo)||!Number.isSafeInteger(p.repoId)||!/^checkpoints\/[a-z0-9_-]{1,60}$/.test(p.branch)||!path.isAbsolute(p.dir))throw Error("settings");
}
function lock(dir){
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,"running");
    try{fs.writeFileSync(file,String(process.pid),{flag:"wx"});}
    catch(e){
        if(e.code!=="EEXIST")throw e;
        const pid=Number(fs.readFileSync(file,"utf8"));
        if(!pid||Date.now()-fs.statSync(file).mtimeMs<180000)return;
        try{process.kill(pid,0);return;}catch(err){if(err.code!=="ESRCH")return;}
        fs.unlinkSync(file);fs.writeFileSync(file,String(process.pid),{flag:"wx"});
    }
    return ()=>fs.rmSync(file,{force:true});
}
async function update(root,p,send=publish,now=Date.now()){
    check(p);
    const dir=path.join(root,p.id),file=path.join(dir,"state.json"),release=lock(dir);
    if(!release)return {busy:true};
    try{
        let state=load(file,{});
        try{
            state=snapshot(dir,p,state,now);
            state.checked=now;
            if(state.commit===state.confirmed||!(state.retryAt>now))state.issue=null;
            save(file,state);
            if(state.commit!==state.confirmed&&!(state.retryAt>now)){
                const recheck=!!state.pendingPush;
                state.pendingPush=true;save(file,state);
                await send(dir,p,state.commit,recheck);
                delete state.pendingPush;
                Object.assign(state,{confirmed:state.commit,uploaded:Date.now(),retryAt:0,failures:0});
            }
        }catch(e){
            const code=/^[\w-]{1,32}$/.test(e.message)?e.message:"unavailable";
            state.issue=code;state.failures=(state.failures||0)+1;
            state.retryAt=Math.max(e.retryAt||0,now+Math.min(1800000,15000*2**Math.min(7,state.failures)));
        }
        save(file,state);
        return state;
    }finally{release();}
}
if(require.main===module){
    (async()=>{
        const root=base(),projects=load(path.join(root,"projects.json"),[]);
        for(const p of projects)if(p.enabled){
            const s=await update(root,p);
            if(s.issue)process.exitCode=2;
            if(!s.busy&&p.mirrors?.length)await require("./replicas").replicate(root,p);
            if(process.argv.includes("--status"))console.log(p.id,JSON.stringify(s));
        }
    })().catch(()=>{process.exitCode=1;});
}
module.exports={base,collect,update,safeFile,binaryOrSecret,check,run,privateRepo,account,createPrivate,discover};
