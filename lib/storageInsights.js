"use strict";

// Serialized alongside storageAgent for local and SSH workers. This observer
// only reads metadata. No path, command or move permission comes from a row.
function storageInsights({home,roaming,sys,env,now,state,hash,plain,measure,save}){
    const fs=require("node:fs"),path=require("node:path"),join=path.join;
    const date=Math.floor(now/86400000),today=(state.survey||[]).find(d=>d.date===date);
    const local=env?env.local||join(home,"AppData","Local"):process.env.LOCALAPPDATA;
    const installs=env?env.programs||[]:[process.env.ProgramW6432||process.env.ProgramFiles,process.env["ProgramFiles(x86)"]];
    const jobs=new Map(),reports=[],sources=new Set(),known=new Set();
    let partial=false,limited=false;
    const matchesVolume=dir=>dir&&path.isAbsolute(dir)&&(env||path.parse(dir).root.slice(0,2).toUpperCase()===sys);
    function folder(dir){
        if(!matchesVolume(dir))return false;
        try{
            if(!fs.lstatSync(dir,{throwIfNoEntry:false}))return false;
            plain(dir,true);return true;
        }catch{partial=true;return false;}
    }
    function add(dir,scope,label,kind,priority=2){
        const id=hash([scope,label.toLowerCase()]).slice(0,24);
        if(!jobs.has(id))jobs.set(id,{id,dir,scope,label,kind,priority});
    }
    function list(dir,scope){
        if(!folder(dir)||sources.has(dir.toLowerCase()))return;
        sources.add(dir.toLowerCase());
        let children;
        try{children=fs.readdirSync(dir,{withFileTypes:true});}catch{partial=true;return;}
        for(const entry of children){
            if(!entry.isDirectory()||entry.isSymbolicLink())continue;
            const label=entry.name,n=label.toLowerCase();
            if(label.length>80||/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(label)){partial=true;continue;}
            if((scope==="roaming"&&n==="code")||(scope==="local"&&n==="programs"))continue;
            // Windows owns these trees. Do not query their contents or change ACLs.
            if(["windowsapps","modifiablewindowsapps","windows nt","windows defender"].includes(n))continue;
            let kind="protected",priority=2;
            if(scope==="local"){
                if(["google","chromium","comet","perplexity"].includes(n))kind="browser";
                if(n==="pip")kind="pip";
                if(n==="npm-cache")kind="npm";
                if(n==="temp")kind="temp";
                if(kind!=="protected")priority=0;
            }
            if(["programs","x86","userApps"].includes(scope)){
                if(!/^(?:common files|microsoft|windows|internet explorer|nodejs|python|powershell|dotnet|git$|nvidia|postgresql|mysql|openai|codex|harbor|tailscale|openssh|reference assemblies|java)/i.test(n)){
                    kind="app";priority=1;
                }
            }
            add(join(dir,label),scope,label,kind,priority);
        }
    }
    if(local){
        list(local,"local");
        list(join(local,"Programs"),"userApps");
    }
    list(roaming,"roaming");
    installs.slice(0,2).forEach((dir,i)=>list(dir,i?"x86":"programs"));
    for(const label of ["Downloads","Desktop","Videos","Documents","Pictures","Music",".cache"]){
        const dir=join(home,label);
        if(folder(dir))add(dir,"home",label,label===".cache"?"protected":"personal",1);
    }
    function cachePath(job,dir){
        const rel=path.relative(job.dir,dir).split(path.sep).join("/").toLowerCase();
        if(job.kind==="pip")return /^cache\/(http-v2|http|wheels)(\/|$)/.test(rel);
        if(job.kind==="npm")return /^_cacache(\/|$)/.test(rel);
        if(job.kind!=="browser")return false;
        const prefix=({google:"chrome/",perplexity:"comet/"})[job.label.toLowerCase()]||"";
        return rel.startsWith(prefix)&&/^user data\/(default|profile \d+)\/(cache|code cache)(\/|$)/.test(rel.slice(prefix.length));
    }
    const until=Date.now()+(env?.surveyMs??35000);
    let remaining=env?.surveyLimit??300000;
    function inspect(job){
        let size=0,cache=0,incomplete=false,guarded=false;
        if(!folder(job.dir))return;
        const pending=[job.dir];
        while(pending.length){
            const dir=pending.pop();
            if(remaining<=0||Date.now()>=until){limited=incomplete=true;break;}
            try{
                const canCount=cachePath(job,dir);
                for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
                    if(--remaining<0||(!(remaining%128)&&Date.now()>=until)){limited=incomplete=true;break;}
                    if(entry.isSymbolicLink())continue;
                    if(/^(\.git|agents\.md|project_context\.md|skill\.md|\.codex|\.vscode|globalstorage)$/i.test(entry.name))guarded=true;
                    const file=join(dir,entry.name);
                    if(entry.isDirectory()){pending.push(file);continue;}
                    if(!entry.isFile())continue;
                    try{
                        const s=fs.lstatSync(file,{bigint:true});
                        if(!s.isFile()||s.isSymbolicLink())continue;
                        if(s.nlink>1n){
                            const key=s.dev+"-"+s.ino;
                            if(known.has(key))continue;
                            known.add(key);
                        }
                        size+=Number(s.size);
                        if(canCount&&s.nlink===1n)cache+=Number(s.size);
                    }catch{incomplete=true;}
                }
            }catch{incomplete=true;}
        }
        if(incomplete)partial=true;
        return [size,guarded||incomplete?0:cache,+incomplete,+guarded];
    }
    // A second panel reuses today's sample. Keep only bounded numbers keyed
    // by opaque identifiers. Resolve app labels on the owning PC at view time.
    const history=(state.survey||[]).filter(s=>s.date>=date-31&&s.date<date);
    let sample=today;
    if(measure||!today){
        const sizes={};
        const queue=Array.from(jobs.values()).sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id));
        for(const job of queue){
            if(limited)break;
            const data=inspect(job);
            if(data)sizes[job.id]=data;
        }
        const entries=Object.entries(sizes).sort((a,b)=>b[1][0]-a[1][0]);
        if(entries.length>320)limited=true;
        sample={date,at:now,partial:partial||limited,sizes:Object.fromEntries(entries.slice(0,320))};
        state.survey=[...history,sample];save();
    }
    const previous=[1,7,30].map(n=>history.find(s=>s.date===date-n)?.sizes);
    for(const {id,scope,label,kind} of jobs.values()){
        const data=sample.sizes[id];
        if(!data)continue;
        const [size,cache,incomplete,guarded]=data;
        if(!size&&!incomplete)continue;
        const growth=previous.map(s=>!incomplete&&s?.[id]&&!s[id][2]?size-s[id][0]:null);
        reports.push({scope,label,kind:guarded?"protected":kind,size,cache,incomplete:!!incomplete,growth});
    }
    // Keep room for the rest of the report in the bounded SSH response.
    const bySize=reports.sort((a,b)=>b.size-a.size);
    const growth=r=>Math.max(0,...r.growth);
    const rising=bySize.filter(r=>growth(r)>0).sort((a,b)=>growth(b)-growth(a));
    const apps=bySize.filter(r=>["programs","x86","userApps"].includes(r.scope));
    const top=Array.from(new Set([...bySize.filter(r=>r.cache),...rising.slice(0,12),...apps.slice(0,15),...bySize])).slice(0,60);
    return {at:sample.at,partial:sample.partial||partial,total:reports.length,rows:top};
}
module.exports={storageInsights};
