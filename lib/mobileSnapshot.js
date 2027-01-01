"use strict";
const fs=require("node:fs"),path=require("node:path"),{randomUUID}=require("node:crypto");
const {isDeepStrictEqual}=require("node:util");
const {same,safeFile}=require("./skillRoutes");

const invalid=()=>{throw Error("Проверьте файлы фонового режима Harbor.");};
const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false});
function directory(dir){
    const s=stat(dir);
    if(!s?.isDirectory()||s.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir))invalid();
}
function contents(source){
    const roots=["package.json","lib","desk","profiles/bin/rpc-lines.js","assets/HarborTray.exe","assets/harbor.png",
        "assets/HandoffView.exe","assets/HandoffRelay.exe"];
    // The pre-bundle 5.0 reader uses these modules directly. Staging a
    // different release must use that release's reader, never our own.
    if(stat(path.join(source,"lib/knowledgeVault.js"))&&!stat(path.join(source,"lib/skillReaderBundle.js")))
        for(const name of ["store","native","preferences","knowledge"])roots.push("skills/lib/"+name+".js");
    const files=new Map();
    function visit(rel){
        const from=path.join(source,rel);
        if(stat(from)?.isDirectory()){
            directory(from);
            for(const name of fs.readdirSync(from))if(name!=="test")visit(path.join(rel,name));
        }else{
            if(!safeFile(from,16*1024*1024))invalid();
            files.set(path.normalize(rel),fs.readFileSync(from));
        }
    }
    for(const rel of roots)visit(rel);
    for(const f of ["lib/standalone.js","lib/background.js","lib/mobileWorkers.js","lib/deskHost.js","desk/server.js"])
        if(!files.has(path.normalize(f)))invalid();
    return files;
}
function matches(file,bytes,rel){
    if(!safeFile(file,rel==="package.json"?4*1024*1024:bytes.length))return false;
    const actual=fs.readFileSync(file);
    if(actual.equals(bytes))return true;
    if(rel!=="package.json")return false;
    // VS Code can stamp a new installation time on an identical VSIX.
    // Compare every package field other than that editor-owned metadata.
    const manifest=raw=>{
        const data=JSON.parse(raw.toString("utf8"));
        delete data.__metadata;
        return data;
    };
    return isDeepStrictEqual(manifest(bytes),manifest(actual));
}
function missing(dir,files){
    directory(dir);
    const checked=new Set(),pending=[];
    for(const [rel,bytes] of files){
        const dest=path.join(dir,rel);
        for(let parent=path.dirname(dest);parent!==dir&&!checked.has(parent);parent=path.dirname(parent)){
            checked.add(parent);
            if(stat(parent))directory(parent);
        }
        if(!stat(dest))pending.push([rel,bytes]);
        else if(!matches(dest,bytes,rel))invalid();
    }
    return pending;
}
function parents(dir,rel){
    for(const name of rel.split(path.sep).slice(0,-1)){
        dir=path.join(dir,name);
        if(!stat(dir))try{fs.mkdirSync(dir);}catch(e){if(e.code!=="EEXIST")throw e;}
        directory(dir);
    }
}
// Only add missing files. An old installer may already be running this
// version's tray. Never overwrite a loaded binary or a conflicting file.
function complete(target,files){
    const pending=missing(target,files);
    for(const [rel,bytes] of pending){
        parents(target,rel);
        const dest=path.join(target,rel),tmp=dest+"-"+randomUUID();
        fs.writeFileSync(tmp,bytes,{flag:"wx",mode:0o600});
        try{
            // Same-volume link publishes all bytes at once, without replacing
            // a file another window may have just supplied.
            try{fs.linkSync(tmp,dest);}catch(e){if(e.code!=="EEXIST")throw e;}
        }finally{fs.unlinkSync(tmp);}
        if(!matches(dest,bytes,rel))invalid();
    }
}
function stage(source,target){
    target=path.resolve(target);
    directory(path.dirname(target));
    const files=contents(source);
    if(stat(target))return complete(target,files);
    const tmp=target+"-"+randomUUID();
    fs.mkdirSync(tmp);
    let published=false;
    try{
        for(const [rel,bytes] of files){
            const dest=path.join(tmp,rel);
            fs.mkdirSync(path.dirname(dest),{recursive:true});
            fs.writeFileSync(dest,bytes,{flag:"wx"});
        }
        if(missing(tmp,files).length)invalid();
        try{fs.renameSync(tmp,target);published=true;}
        catch(e){
            if(!stat(target))throw e;
            complete(target,files);
        }
    }finally{
        if(!published){
            directory(tmp);
            fs.rmSync(tmp,{recursive:true,force:true});
        }
    }
}
module.exports={stage};
