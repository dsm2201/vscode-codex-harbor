"use strict";

// Runs on the machine that owns the data. A request can select an operation
// and one enumerated volume, never a path, executable, user or SSH option.
// env is injected only by local filesystem tests, never decoded from the wire.
function storageAgent(q,windowsStorage,storageFiles,env){
    const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
    const platform=env?.platform||windowsStorage(),now=env?.now||Date.now(),day=86400000;
    const home=env?.home||require("node:os").homedir(),base=path.join(home,".codex");
    const code=path.join(env?.roaming||process.env.APPDATA,"Code");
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
    function installers(){
        const rows=[],dir=path.join(code,"CachedExtensionVSIXs");
        if(!exists(dir))return rows;
        plain(dir,true);
        for(const name of fs.readdirSync(dir).sort()){
            if(!/^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*-\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?(?:\.vsix)?$/i.test(name))continue;
            const file=path.join(dir,name);
            try{
                const s=plain(file,false);
                if(s.size<22||now-Math.max(s.mtimeMs,s.birthtimeMs)<30*day)continue;
                const fd=fs.openSync(file,"r"),buf=Buffer.alloc(4);
                try{fs.readSync(fd,buf,0,4,0);}finally{fs.closeSync(fd);}
                if(buf.readUInt32LE(0)===0x04034b50)rows.push({file,size:s.size,ino:s.ino,mtime:s.mtimeMs});
            }catch{}
        }
        return rows;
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
        const groups={active:0,archive:0,codex:0,extensions:0,packages:0,web:0,editor:0};
        const seen=new Set(),logs=[],archive=[];
        let partial=false,unavailable="";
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
                        groups[group]+=s.size;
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
        walk(path.join(code,"CachedExtensionVSIXs"),"packages");
        walk(code,"editor");
        const total=Object.values(groups).reduce((a,b)=>a+b,0);
        const date=Math.floor(now/day);
        let days=state.days.filter(x=>x.date>=date-46&&x.date<=date);
        if(!partial){
            days=days.filter(x=>x.date!==date);
            days.push({date,total});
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
        return {groups,total,partial,unavailable,top,archive,compressedBytes,allocationOK,week:growth(7),month:growth(30)};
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
        const m=state.move,cache=installers();
        const {choices,target}=selected(),tot=rows=>rows.reduce((v,r)=>v+r.size,0);
        const binding=[sid,drives.map(x=>[x.drive,x.serial]).sort(),sys,disk(sys).serial,target,target&&disk(target).serial,m,state.auto===true];
        const stamp=hash(binding);
        const tickets={settings:stamp,clean:hash([stamp,cache]),compress:hash([stamp,archive]),
            move:hash([stamp,info.groups.active,info.groups.archive])};
        const canCompress=info.allocationOK&&disk(sys).ntfs&&disk(sys).cluster<=4096;
        return {cache,archive,view:{...info,target,tickets,choices,writers,system:sys,source:m?.drive||sys,auto:state.auto===true,
            eligible:canCompress?tot(archive.filter(r=>r.eligible)):0,
            reversible:canCompress?tot(archive.filter(r=>r.reversible)):0,
            cleanable:tot(cache),lastClean:state.lastClean||null,
            drives:drives.map(({drive,ntfs})=>({...peek(drive),ntfs})),
            phase:m?.phase||"",released:m?.released===true,parked:m&&!m.released?m.bytes:0}};
    }
    let state,drives,sid,files;
    try{
        plain(home,true);ensure(local);
        state=read();
        const probe=()=>{
            const list=[peek(sys)];
            if(state.move&&/^[A-Z]:$/.test(state.move.drive))list.push(peek(state.move.drive));
            return {disks:list};
        };
        if(q.op==="monitor"&&state.sampled===Math.floor(now/day))return probe();
        acquire();
        try{
            state=read();
            if(q.op!=="monitor"||state.move)({drives,sid}=platform.volumes());
            files=storageFiles({base,sys,state,save,platform,source:state.move?.drive||sys,disk,folder,ensure,plain,exists,fail});
            if(q.op==="monitor"){
                if(state.sampled!==Math.floor(now/day)){
                    if(state.auto===true)state.lastClean={...clean(installers()),at:now};
                    inventory(false);
                    state.sampled=Math.floor(now/day);save();
                }
                return probe();
            }
            const {cache,archive,view}=scan();
            if(q.op==="scan")return view;
            const kind=({clean:"clean",compress:"compress",expand:"compress",move:"move",rollback:"settings",finalize:"settings",auto:"settings",target:"settings"})[q.op];
            if(!kind||!q.ticket||q.ticket!==view.tickets[kind])fail("changed");
            let result;
            switch(q.op){
            case "auto":
                if(typeof q.on!=="boolean")fail("state");
                state.auto=q.on;save();break;
            case "target":{
                if(!view.choices.includes(q.drive)||state.move)fail("volume");
                state.target={drive:q.drive,serial:disk(q.drive).serial};save();break;
            }
            case "clean":
                result=clean(cache);state.lastClean={...result,at:now};save();break;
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
            return {...scan().view,result:result||{saved:true}};
        }finally{fs.unlinkSync(lock);}
    }catch(e){
        if(env?.debug)throw e;
        return {error:e.reason||({ENOSPC:"space",EBUSY:"busy",EACCES:"access",EPERM:"access",ENOENT:"missing"})[e.code]||"storage"};
    }
}
module.exports={storageAgent};
