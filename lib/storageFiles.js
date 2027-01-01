"use strict";

// Two fixed, independent journals. History always moves as a pair so archive
// remains a same-volume rename. The installer cache never includes extensions.
function storageFiles({base,sys,state,save,platform,source,disk,folder,ensure,plain,exists,fail,packages=false}){
    const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
    const names=packages?["CachedExtensionVSIXs"]:["sessions","archived_sessions"],join=path.join;
    const slot=packages?"packageMove":"move",prefix=packages?"installers-":"move-";
    const link=(dir,name)=>join(dir,name);
    const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
    const id=()=>crypto.randomBytes(12).toString("hex");
    const valid=x=>typeof x==="string"&&/^[a-f0-9]{24}$/.test(x);
    const digest=file=>{
        const stat=plain(file,false),fd=fs.openSync(file,"r");
        const hash=crypto.createHash("sha256"),buf=Buffer.allocUnsafe(1024*1024);
        try{
            let n;
            while((n=fs.readSync(fd,buf,0,buf.length,null))>0)hash.update(buf.subarray(0,n));
            const now=plain(file,false);
            if(stat.ino!==now.ino||stat.mtimeMs!==now.mtimeMs||stat.size!==now.size)fail("changed");
            return hash.digest("hex");
        }finally{fs.closeSync(fd);}
    };
    function copy(from,to,sha){
        plain(from,false);plain(path.dirname(to),true);
        fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
        const fd=fs.openSync(to,"r+");
        try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        if(digest(to)!==sha)fail("verify");
    }
    function tree(root,create){
        if(!exists(root)&&create)fs.mkdirSync(root);
        plain(root,true);
        return root;
    }
    function enough(d,bytes){
        if(platform.space(d.root).free<bytes+Math.max(512*1024**2,d.cluster*128))fail("space");
    }
    // A manifest lives only in memory. Persist its digest, never titles or paths.
    function manifest(root,dest){
        const hash=crypto.createHash("sha256");
        let bytes=0;
        function visit(rel){
            const dir=tree(join(root,rel));
            if(dest)tree(join(dest,rel),true);
            hash.update(JSON.stringify([rel]));
            for(const entry of fs.readdirSync(dir).sort()){
                const name=join(rel,entry),f=join(root,name);
                if(fs.lstatSync(f).isDirectory())visit(name);
                else{
                    bytes+=plain(f,false).size;
                    const sha=digest(f);
                    hash.update(JSON.stringify([name,sha]));
                    if(dest)copy(f,join(dest,name),sha);
                }
            }
        }
        for(const n of names)visit(n);
        return {hash:hash.digest("hex"),bytes};
    }
    // Mounted links are validated through their target, never through an
    // untrusted path stored in settings. Refuse an unavailable/replaced volume.
    function location(m=state[slot]){
        if(!m)return base;
        if(!valid(m.id))fail("state");
        const d=disk(m.drive);
        if(m.serial!==d.serial)fail("volume");
        return tree(join(folder(d,false),prefix+m.id));
    }
    function linked(n,live){
        const p=link(base,n),t=link(live,n);
        return fs.lstatSync(p).isSymbolicLink()&&same(path.resolve(fs.readlinkSync(p)),t)&&
            same(fs.realpathSync.native(p),t);
    }
    function mounted(){
        const m=state[slot];
        if(!m)return base;
        if(m.phase!=="mounted")fail("interrupted");
        const live=tree(join(location(m),"current"));
        for(const n of names)if(!linked(n,live))fail("unsafe");
        return live;
    }
    function idle(){
        if(!platform.idle())fail("busy");
    }
    function park(m){
        if(!valid(m.id))fail("state");
        return join(base,".harbor-original-"+m.id);
    }
    function checkedRename(from,to){
        plain(from,true);
        if(exists(to))fail("changed");
        fs.renameSync(from,to);
    }
    // Recovery can be repeated after any single rename or junction creation.
    // Unknown files or a new regular directory at the old name stop recovery.
    function recover(){
        const m=state[slot],dir=location(m),live=tree(join(dir,"current"));
        const restoring=m.phase==="returning";
        if(!restoring&&m.phase!=="switching")fail("state");
        if(restoring&&!valid(m.restore))fail("state");
        const staged=tree(restoring?join(base,".harbor-return-"+m.restore):park(m));
        // A writer might have resumed between an interrupted switch and
        // recovery. Never hide newer turns by putting an older tree in front.
        if(manifest(live).hash!==(restoring?m.returnHash:m.hash))fail("changed");
        for(const n of names){
            const p=link(base,n),s=link(staged,n);
            if(exists(p)&&fs.lstatSync(p).isSymbolicLink()){
                if(!linked(n,live)||!exists(s))fail("unsafe");
                fs.unlinkSync(p);
            }
            if(!exists(p))checkedRename(s,p);
            if(exists(s))fail("changed");
            plain(p,true);
        }
        if(manifest(base).hash!==(restoring?m.returnHash:m.hash))fail("verify");
        delete state[slot];save();
        fs.rmdirSync(staged);
    }
    function move(d,validate){
        if(state[slot]||source!==sys||!disk(sys).ntfs||!d.ntfs)fail("volume");
        idle();
        plain(base,true);
        validate?.();
        const original=manifest(base);
        enough(d,original.bytes*2);
        const m={id:id(),drive:d.drive,serial:d.serial,phase:"switching",hash:original.hash,bytes:original.bytes};
        const dir=tree(join(folder(d,true),prefix+m.id),true);
        const backup=tree(join(dir,"backup"),true),live=tree(join(dir,"current"),true);
        if(manifest(base,backup).hash!==m.hash||manifest(backup,live).hash!==m.hash||
            manifest(live).hash!==m.hash||manifest(base).hash!==m.hash)fail("changed");
        idle();
        validate?.();
        const originalDir=tree(park(m),true);
        state[slot]=m;save();
        try{
            for(const n of names){
                checkedRename(link(base,n),link(originalDir,n));
                fs.symlinkSync(link(live,n),link(base,n),"junction");
                if(!linked(n,live))fail("verify");
            }
            if(manifest(originalDir).hash!==m.hash)fail("changed");
            idle();
            m.phase="mounted";save();
        }catch(e){
            m.phase="switching";
            try{recover();}catch{fail("interrupted");}
            throw e;
        }
        return {bytes:m.bytes};
    }
    function rollback(){
        idle();
        const m=state[slot];
        if(!m)fail("state");
        if(m.phase!=="mounted"){recover();return {};}
        const live=mounted(),latest=manifest(live);
        if(!m.releasing&&latest.hash===m.hash&&manifest(park(m)).hash===m.hash){
            m.phase="switching";save();
        }else{
            // A rollback must carry messages written since the switch. Keep
            // both copies on the secondary drive even after returning home.
            enough(disk(sys),latest.bytes);
            const rid=id(),cache=tree(join(base,".harbor-return-"+rid),true);
            if(manifest(live,cache).hash!==latest.hash||manifest(cache).hash!==latest.hash)fail("changed");
            idle();
            Object.assign(m,{phase:"returning",restore:rid,returnHash:latest.hash});save();
        }
        recover();return {bytes:latest.bytes};
    }
    function finalize(){
        // Only remove parked, byte-identical duplicates on explicit approval.
        // Leave the verified full backup on the target, including archived chats.
        const m=state[slot];
        if(!m||m.released)fail("state");
        // A remote viewer can keep the live Owner on the target disk open.
        // Only a detached history snapshot may be released in this case.
        // Switching, rollback and installer maintenance still require full idle.
        const connections=!packages&&platform.writers?.();
        const remoteOnly=connections?.clients>0&&connections.editor===false&&connections.tray===false;
        if(!remoteOnly)idle();
        const live=mounted(),original=park(m),backup=tree(join(location(),"backup"));
        if(manifest(backup).hash!==m.hash)fail("verify");
        manifest(live);
        if(!m.releasing&&manifest(original).hash!==m.hash)fail("changed");
        if(exists(original)){
            const files=[];
            function preflight(rel){
                const p=tree(join(original,rel));
                for(const name of fs.readdirSync(p)){
                    if(!rel&&!names.includes(name))fail("changed");
                    const sub=join(rel,name),f=join(p,name);
                    if(fs.lstatSync(f).isDirectory())preflight(sub);
                    else{
                        plain(f,false);plain(join(backup,sub),false);
                        files.push(f);
                    }
                }
            }
            preflight("");
            // Check every parked file for locks before removing even the first.
            if(remoteOnly)for(let i=0;i<files.length;i+=100){
                const batch=files.slice(i,i+100),stats=platform.allocation(batch);
                if(stats.length!==batch.length||stats.some(s=>s.unsafe!==false))fail("busy");
            }
        }
        if(remoteOnly){
            const w=platform.writers();
            if(w.editor!==false||w.tray!==false)fail("busy");
            mounted();
        }
        m.releasing=true;save();
        function removeCopy(rel){
            const p=tree(join(original,rel));
            for(const entry of fs.readdirSync(p)){
                if(!rel&&!names.includes(entry))fail("changed");
                const sub=join(rel,entry),f=join(p,entry);
                if(fs.lstatSync(f).isDirectory())removeCopy(sub);
                else{
                    if(digest(f)!==digest(join(backup,sub)))fail("changed");
                    plain(f,false);fs.unlinkSync(f);
                }
            }
            fs.rmdirSync(p);
        }
        if(exists(original))removeCopy("");
        m.released=true;save();
        return {bytes:m.bytes};
    }
    function archive(rows,d,on){
        if(packages||state.move)fail("volume");
        if(!disk(sys).ntfs||disk(sys).cluster>4096)fail("ntfs");
        const approved=rows.filter(r=>on?r.eligible:r.reversible);
        if(!approved.length)fail("changed");
        if(on)enough(d,approved.reduce((v,r)=>v+r.size,0));
        else enough(disk(sys),approved.reduce((v,r)=>v+r.size,0));
        const dest=on?tree(join(folder(d,true),"archives"),true):null;
        let delta=0,count=0;
        for(const r of approved){
            const file=r.file,before=plain(file,false),sha=digest(file);
            const key=path.basename(file);
            if(on){
                const to=join(dest,sha+".jsonl");
                if(!exists(to))copy(file,to,sha);
                if(digest(to)!==sha)fail("verify");
            }else if(state.compressed[key]?.sha!==sha)fail("changed");
            const now=plain(file,false);
            if(now.ino!==before.ino||now.mtimeMs!==before.mtimeMs||now.size!==r.size||digest(file)!==sha)fail("changed");
            const [status]=platform.allocation([file]);
            if(status.unsafe||status.compressed===on)fail("busy");
            if(on){
                state.compressed[key]={sha,drive:d.drive};save();
            }
            platform.compress(file,on);
            const [after]=platform.allocation([file]);
            if(digest(file)!==sha||after.compressed!==on)fail("verify");
            if(!on){delete state.compressed[key];save();}
            count++;delta+=r.allocated-after.bytes;
        }
        return {count,delta,verified:true};
    }
    return {mounted,move,rollback,finalize,archive};
}
module.exports={storageFiles};
