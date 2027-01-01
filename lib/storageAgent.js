"use strict";
const {storageInsights}=require("./storageInsights");

// Runs on the machine that owns the data. A request can select an operation
// and one enumerated volume, never a path, executable, user or SSH option.
// env is injected only by local filesystem tests, never decoded from the wire.
function storageAgent(q,windowsStorage,storageFiles,env){
    const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
    const platform=env?.platform||windowsStorage(),now=env?.now||Date.now(),day=86400000;
    const home=env?.home||require("node:os").homedir(),base=path.join(home,".codex");
    const roaming=env?.roaming||process.env.APPDATA,code=path.join(roaming,"Code");
    const gi=1024**3,date=Math.floor(now/day);
    const sys=env?.sys||path.parse(home).root.slice(0,2).toUpperCase();
    const local=path.join(home,".codex-harbor-storage"),store=path.join(local,"storage.json"),lock=path.join(local,"operation.lock");
    const hash=x=>crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex");
    function fail(code){throw Object.assign(Error(code),{reason:code});}
    function exists(f){return !!fs.lstatSync(f,{throwIfNoEntry:false});}
    function plain(f,dir){
        const s=fs.lstatSync(f);
        if(s.isSymbolicLink()||!(dir?s.isDirectory():s.isFile()&&s.nlink===1)||
            path.resolve(f).toLowerCase()!==fs.realpathSync.native(f).toLowerCase())fail("unsafe");
        return s;
    }
    function ensure(f){
        if(!exists(f))fs.mkdirSync(f,{mode:0o700});
        plain(f,true);return f;
    }
    const root=drive=>env?.roots[drive]||drive+"\\";
    const peek=drive=>({drive,...platform.space(root(drive))});
    function read(){
        if(!exists(store))return {days:[],compressed:{}};
        if(plain(store,false).size>2097152)fail("state");
        const state=JSON.parse(fs.readFileSync(store,"utf8"));
        if(!state||!Array.isArray(state.days)||!state.compressed||typeof state.compressed!=="object")fail("state");
        return state;
    }
    function save(){
        const tmp=store+"-"+crypto.randomUUID();
        const fd=fs.openSync(tmp,"wx",0o600);
        try{fs.writeFileSync(fd,JSON.stringify(state));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        fs.renameSync(tmp,store);
    }
    function acquire(){
        if(exists(lock)){
            const s=plain(lock,false);
            if(now-s.mtimeMs<60000||s.size>64)fail("locked");
            const pid=Number(fs.readFileSync(lock,"utf8"));
            if(!Number.isSafeInteger(pid)||pid<=0)fail("locked");
            try{process.kill(pid,0);fail("locked");}catch(e){if(e.code!=="ESRCH")fail("locked");}
            // Serialize reclamation as well as normal starts.
            const claim=lock+".reclaim";
            try{fs.mkdirSync(claim);}catch{fail("locked");}
            try{if(plain(lock,false).ino!==s.ino)fail("locked");fs.unlinkSync(lock);}
            finally{fs.rmdirSync(claim);}
        }
        try{fs.writeFileSync(lock,String(process.pid),{flag:"wx",mode:0o600});}
        catch{fail("locked");}
    }
    function titles(){
        const byId=new Map(),index=path.join(base,"session_index.jsonl");
        if(!exists(index))return byId;
        try{
            // The profile switcher deliberately hard-links the shared index.
            // Permit those links for this bounded read only.
            const item=fs.lstatSync(index);
            if(!item.isFile()||item.isSymbolicLink()||fs.realpathSync.native(index).toLowerCase()!==index.toLowerCase())return byId;
            const len=item.size,buf=Buffer.alloc(Math.min(len,4194304));
            const fd=fs.openSync(index,"r");
            try{fs.readSync(fd,buf,0,buf.length,len-buf.length);}finally{fs.closeSync(fd);}
            for(const line of buf.toString("utf8").split("\n")){
                try{
                    const {id,thread_name:t}=JSON.parse(line);
                    if(typeof id==="string"&&typeof t==="string")byId.set(id,t.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g," ").slice(0,110));
                }catch{}
            }
        }catch{}
        return byId;
    }
    function goal(total){
        const n=state.goalGiB;
        if(Number.isSafeInteger(n)&&n>=0&&n*gi<=total)return n*gi;
        return total>=100*gi?50*gi:0;
    }
    function survey(){
        return storageInsights({home,roaming,sys,env,now,state,hash,plain,measure:q.op==="survey",save});
    }
    function packageDir(){
        if(!env&&(!path.resolve(code).toLowerCase().startsWith(home.toLowerCase()+path.sep)||
            path.parse(code).root.slice(0,2).toUpperCase()!==sys))fail("volume");
        if(exists(code))plain(code,true);
        else if(state.packageMove)fail("missing");
        return path.join(packages.mounted(),"CachedExtensionVSIXs");
    }
    function installers(dir){
        const rows=[];
        if(!exists(dir))return {rows,all:[]};
        plain(dir,true);
        const names=fs.readdirSync(dir).sort(),all=[];
        for(const name of names){
            if(!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*-\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?(?:\.vsix)?$/i.test(name))continue;
            const file=path.join(dir,name);
            try{
                const s=plain(file,false);
                if(s.size<22)continue;
                const fd=fs.openSync(file,"r"),buf=Buffer.alloc(4);
                try{fs.readSync(fd,buf,0,4,0);}finally{fs.closeSync(fd);}
                if(buf.readUInt32LE(0)!==0x04034b50)continue;
                const row={file,size:s.size,ino:s.ino,mtime:s.mtimeMs};
                all.push(row);
                if(now-Math.max(s.mtimeMs,s.birthtimeMs)>=7*day)rows.push(row);
            }catch{}
        }
        return {rows,all:all.length===names.length?all:[]};
    }
    function clean(rows){
        let bytes=0,count=0;
        for(const r of rows){
            const s=plain(r.file,false);
            if(s.ino!==r.ino||s.size!==r.size||s.mtimeMs!==r.mtime)fail("changed");
            fs.unlinkSync(r.file);bytes+=s.size;count++;
        }
        return {count,bytes};
    }
    function disk(drive){
        const d=drives.find(d=>d.drive===drive);
        if(!d||!/^[A-Z]:$/.test(drive)||!d.serial)fail("volume");
        return {...d,root:root(drive)};
    }
    const checked=new Set();
    function folder(d,create){
        if(!d.ntfs||d.drive===sys||d.serial===disk(sys).serial)fail("volume");
        const dir=path.join(d.root,"HarborStorage-"+hash([sid,home.toLowerCase()]).slice(0,16));
        if(!checked.has(dir)){
            try{if(!platform.protect(dir,create))fail("acl");}
            catch{fail("acl");}
            checked.add(dir);
        }
        plain(dir,true);
        return dir;
    }
    function inventory(full){
        const groups={active:0,archive:0,codex:0,staging:0,extensions:0,packages:0,web:0,editor:0};
        const seen=new Set(),logs=[],archive=[];
        let partial=false,unavailable="",packageIssue="";
        const staging=path.join(base,"plugins",".remote-plugin-install-staging")+path.sep;
        function walk(dir,group){
            if(!exists(dir))return;
            const items=[dir];
            while(items.length){
                const current=items.pop();
                try{
                    const s=fs.lstatSync(current);
                    if(s.isSymbolicLink())continue;
                    if(s.isDirectory()){
                        for(const name of fs.readdirSync(current)){
                            if(current===base&&["sessions","archived_sessions"].includes(name))continue;
                            if(current===code&&["CachedExtensionVSIXs","WebStorage"].includes(name))continue;
                            items.push(path.join(current,name));
                        }
                    }else if(s.isFile()){
                        const key=s.dev+"-"+s.ino;
                        if(s.nlink>1&&seen.has(key))continue;
                        if(s.nlink>1)seen.add(key);
                        groups[group==="codex"&&current.startsWith(staging)?"staging":group]+=s.size;
                        if(!full||!["active","archive"].includes(group))continue;
                        const name=path.basename(current),match=/^rollout-.*-([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.jsonl$/i.exec(name);
                        if(!match)continue;
                        const row={file:current,size:s.size,mtime:s.mtimeMs,id:match[1],archive:group==="archive"};
                        logs.push(row);
                        if(row.archive&&s.nlink===1&&path.dirname(current)===dir)archive.push(row);
                    }
                }catch{partial=true;}
            }
        }
        try{
            if(exists(base)){
                plain(base,true);
                const live=files.mounted();
                for(const [name,key] of [["sessions","active"],["archived_sessions","archive"]]){
                    const dir=path.join(live,name);
                    if(exists(dir))plain(dir,true);
                    walk(dir,key);
                }
            }
        }catch(e){unavailable=e.reason||"unsafe";partial=true;}
        walk(base,"codex");
        walk(path.join(home,".vscode","extensions"),"extensions");
        walk(path.join(code,"WebStorage"),"web");
        try{walk(packageDir(),"packages");}
        catch(e){packageIssue=e.reason||"unsafe";partial=true;}
        walk(code,"editor");
        const total=Object.values(groups).reduce((a,b)=>a+b,0);
        const date=Math.floor(now/day);
        let days=state.days.filter(x=>x.date>=date-46&&x.date<=date);
        if(!partial){
            days=days.filter(x=>x.date!==date);
            days.push({date,total,groups,free:peek(sys).free});
            state.days=days;save();
        }
        function growth(n){
            const old=days.find(x=>x.date===date-n);
            return old&&!partial?total-old.total:null;
        }
        if(!full)return;
        const byId=titles();
        let compressedBytes=0,allocationOK=true;
        if(!unavailable&&!state.move&&archive.length){
            try{
                const stats=platform.allocation(archive.map(r=>r.file));
                if(stats.length!==archive.length)fail("ntfs");
                archive.forEach((r,i)=>{
                    const info=stats[i];
                    r.allocated=info.bytes;
                    const entry=state.compressed[path.basename(r.file)];
                    r.eligible=!info.unsafe&&!info.compressed&&r.size>=65536&&now-r.mtime>=day;
                    r.reversible=!info.unsafe&&info.compressed&&!!entry;
                    compressedBytes+=Math.max(0,r.size-info.bytes);
                });
            }catch{allocationOK=false;}
        }
        const top=logs.sort((a,b)=>b.size-a.size).slice(0,6).map(r=>({
            title:byId.get(r.id)||"#"+r.id.slice(-8),size:r.size,archive:r.archive,allocated:r.allocated
        }));
        const changes=Object.fromEntries(Object.keys(groups).map(k=>[k,[1,7,30].map(n=>{
            const old=days.find(x=>x.date===date-n)?.groups;
            if(k==="codex"&&!Number.isFinite(old?.staging))return null;
            const prev=old?.[k];
            return !partial&&Number.isFinite(prev)?groups[k]-prev:null;
        })]));
        const free=peek(sys).free;
        const spaceChanges=[1,7,30].map(n=>{
            const prev=days.find(x=>x.date===date-n)?.free;
            return Number.isFinite(prev)?free-prev:null;
        });
        return {groups,total,partial,unavailable,packageIssue,top,archive,compressedBytes,allocationOK,changes,spaceChanges,
            daily:growth(1),week:growth(7),month:growth(30)};
    }
    function selected(){
        const allowed=drives.filter(d=>d.ntfs&&d.drive!==sys&&d.serial&&d.serial!==disk(sys).serial).sort((a,b)=>b.free-a.free);
        const chosen=state.target?allowed.find(d=>d.drive===state.target.drive&&d.serial===state.target.serial):allowed[0];
        return {choices:allowed.map(x=>x.drive),target:chosen?.drive||""};
    }
    function scan(){
        const {archive,...info}=inventory(true);
        let writers=null;
        try{writers=platform.writers?.()||null;}catch{}
        archive.sort((a,b)=>a.file.localeCompare(b.file));
        const m=state.move,p=state.packageMove;
        let cache=[],all=[];
        if(!info.packageIssue){
            try{({rows:cache,all}=installers(packageDir()));}catch(e){info.packageIssue=e.reason||"access";}
        }
        const {choices,target}=selected(),tot=rows=>rows.reduce((v,r)=>v+r.size,0);
        const binding=[sid,drives.map(x=>[x.drive,x.serial]).sort(),sys,disk(sys).serial,target,target&&disk(target).serial,m,p,state.auto===true,state.goalGiB];
        const stamp=hash(binding);
        const tickets={settings:stamp,clean:hash([stamp,cache]),compress:hash([stamp,archive]),installers:hash([stamp,all]),
            move:hash([stamp,info.groups.active,info.groups.archive])};
        const canCompress=info.allocationOK&&disk(sys).ntfs&&disk(sys).cluster<=4096;
        return {cache,archive,view:{...info,target,tickets,choices,writers,system:sys,source:m?.drive||sys,auto:state.auto===true,
            goal:goal(disk(sys).total),installerMove:{phase:p?.phase||"",source:p?.drive||sys,released:p?.released===true,
                movable:!p&&disk(sys).ntfs&&!info.packageIssue&&all.length>0,parked:p&&!p.released?p.bytes:0},
            eligible:canCompress?tot(archive.filter(r=>r.eligible)):0,
            reversible:canCompress?tot(archive.filter(r=>r.reversible)):0,
            cleanable:tot(cache),lastClean:state.lastClean||null,
            drives:drives.map(({drive,ntfs,physical})=>({...peek(drive),ntfs,physical})),
            phase:m?.phase||"",released:m?.released===true,parked:m&&!m.released?m.bytes:0}};
    }
    let state,drives,sid,files,packages;
    function report(view){
        try{view.survey=survey();}catch{view.survey={partial:true,rows:[]};}
        return view;
    }
    try{
        plain(home,true);ensure(local);
        state=read();
        const probe=()=>{
            const list=[peek(sys)];
            list[0].goal=goal(list[0].total);
            for(const m of [state.move,state.packageMove]){
                if(m&&/^[A-Z]:$/.test(m.drive)&&!list.some(d=>d.drive===m.drive)){
                    try{list.push(peek(m.drive));}catch{/* Still return the system reading. */}
                }
            }
            return {disks:list};
        };
        const sampled=()=>state.survey?.some(x=>x.date===date);
        if(q.op==="monitor"&&state.sampled===date&&sampled())return probe();
        acquire();
        try{
            state=read();
            if(q.op!=="monitor"||state.move||state.packageMove)({drives,sid}=platform.volumes());
            const params={sys,state,save,platform,disk,folder,ensure,plain,exists,fail};
            files=storageFiles({...params,base,source:state.move?.drive||sys});
            packages=storageFiles({...params,base:code,packages:true,source:state.packageMove?.drive||sys});
            if(q.op==="monitor"){
                if(state.sampled!==date){
                    if(state.auto===true){
                        try{state.lastClean={...clean(installers(packageDir()).rows),at:now};}
                        catch{state.lastClean={failed:true,at:now};}
                    }
                    inventory(false);
                    state.sampled=date;save();
                }
                if(!sampled())report({});
                return probe();
            }
            const {cache,archive,view}=scan();
            if(q.op==="scan"||q.op==="survey")return report(view);
            const kind=({clean:"clean",compress:"compress",expand:"compress",move:"move",rollback:"settings",finalize:"settings",
                movePackages:"installers",rollbackPackages:"settings",finalizePackages:"settings",goal:"settings",auto:"settings",target:"settings"})[q.op];
            if(!kind||!q.ticket||q.ticket!==view.tickets[kind])fail("changed");
            let result;
            switch(q.op){
            case "goal":
                if(!Number.isSafeInteger(q.gib)||q.gib<0||q.gib*gi>disk(sys).total)fail("state");
                state.goalGiB=q.gib;save();break;
            case "auto":
                if(typeof q.on!=="boolean")fail("state");
                state.auto=q.on;save();break;
            case "target":{
                if(!view.choices.includes(q.drive)||(state.move&&state.packageMove))fail("volume");
                state.target={drive:q.drive,serial:disk(q.drive).serial};save();break;
            }
            case "clean":
                if(view.packageIssue||!cache.length)fail("changed");
                result=clean(cache);state.lastClean={...result,at:now};save();break;
            case "movePackages":
                if(!view.installerMove.movable)fail("unsafe");
                result=packages.move(disk(view.target),()=>{
                    const latest=installers(packageDir()).all;
                    if(!latest.length||hash([view.tickets.settings,latest])!==view.tickets.installers)fail("changed");
                });break;
            case "rollbackPackages":
                plain(code,true);result=packages.rollback();break;
            case "finalizePackages":
                if(view.packageIssue)fail("unsafe");
                result=packages.finalize();break;
            case "compress":case "expand":
                if(view.unavailable||!view.allocationOK)fail("unsafe");
                result=files.archive(archive,q.op==="compress"?disk(view.target):null,q.op==="compress");break;
            case "move":
                if(view.unavailable)fail("unsafe");
                result=files.move(disk(view.target));break;
            case "rollback":result=files.rollback();break;
            case "finalize":result=files.finalize();break;
            default:fail("state");
            }
            return {...report(scan().view),result:result||{saved:true}};
        }finally{fs.unlinkSync(lock);}
    }catch(e){
        if(env?.debug)throw e;
        return {error:e.reason||({ENOSPC:"space",EBUSY:"busy",EACCES:"access",EPERM:"access",ENOENT:"missing"})[e.code]||"storage"};
    }
}
module.exports={storageAgent};
