"use strict";
// Working-tree transport. No shell archives, links, in-place merges or writes
// to the source. Both endpoints validate names independently.
const fs=require("node:fs"),f=fs.promises,path=require("node:path"),crypto=require("node:crypto");
const {execFile}=require("node:child_process"),exec=require("node:util").promisify(execFile);
const {same,safeName}=require("./chatProjects");
const block=384*1024,limit=1024**3,maxFiles=20000;
const omit=/^(?:\.git|\.svn|\.hg|\.codex|\.ssh|\.gnupg|\.aws|\.azure|\.kube|\.npmrc|\.pypirc|\.netrc|\.git-credentials|\.env(?:\..*)?|\.venv|venv|node_modules|__pycache__|\.pytest_cache|\.next|\.cache|\.idea|\.vs|\.vscode|\.harbor-.*|id_(rsa|ed25519|ecdsa).*|(?:accounts?|auth|credentials?|tokens?|secrets?)(?:\.(?!js$|ts$|py$|rs$|go$|cs$|tsx$|jsx$|java$).+)?|.*\.(?:pem|pfx|p8|p12|key|kdbx|sqlite[0-9]*|db|log|lnk))$/i;
const bad=/[<>:"\\|?*\x00-\x1f]|[ .]$|^(?:con|nul|prn|aux|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i;
function requireOK(ok,reason="files"){if(!ok)throw Error(reason);}
function parts(name){
    requireOK(typeof name==="string"&&name.length>0&&name.length<1024);
    const list=name.split("/");
    requireOK(list.length<55&&list.every(s=>s&&!bad.test(s)&&!omit.test(s)&&!s.includes("\uFFFD")));
    return list;
}
const digest=bytes=>crypto.createHash("sha256").update(bytes).digest("hex");
function validate(plan){
    requireOK(Array.isArray(plan?.files)&&plan.files.length>0&&plan.files.length<=maxFiles);
    const names=new Set();let total=0;
    for(const entry of plan.files){
        const {name,size,hash}=entry;
        parts(name);
        requireOK(!names.has(name.toLowerCase())&&Number.isSafeInteger(size)&&size>=0&&/^[a-f0-9]{64}$/.test(hash));
        names.add(name.toLowerCase());total+=size;
    }
    requireOK(total===plan.bytes&&total<=limit&&plan.hash===digest(JSON.stringify(plan.files)),"manifest");
}
async function inspect(file,folder){
    const s=await f.lstat(file);
    requireOK(!s.isSymbolicLink()&&(folder?s.isDirectory():s.isFile()&&s.nlink===1)&&
        same(file,await f.realpath(file)),"link");
    return s;
}
async function hashFile(file){
    const hash=crypto.createHash("sha256");
    for await(const buf of fs.createReadStream(file))hash.update(buf);
    return hash.digest("hex");
}
async function snapshot(cwd,includeIgnored=false){
    await inspect(cwd,true);
    let include,git=false,branch="",excluded=0,bytes=0;
    // Git's ignore rules also apply to untracked working files in a subfolder.
    if(!includeIgnored){
        for(let dir=cwd;;dir=path.dirname(dir)){
            if(fs.existsSync(path.join(dir,".git"))){git=true;break;}
            if(path.dirname(dir)===dir)break;
        }
        if(git){
            const run=async args=>(await exec("git",["--no-optional-locks","-c","core.fsmonitor=false","-c","core.untrackedCache=false",...args],
                {cwd,windowsHide:true,timeout:20000,maxBuffer:16*1024*1024})).stdout;
            include=new Set((await run(["ls-files","-z","--cached","--others","--exclude-standard","--","."])).split("\0"));
            branch=(await run(["branch","--show-current"])).trim().slice(0,100);
        }
    }
    const files=[];
    async function walk(folder,prefix){
        requireOK(prefix.split("/").length<55,"depth");
        for(const entry of await f.readdir(folder,{withFileTypes:true})){
            const name=prefix+entry.name,file=path.join(folder,entry.name);
            if(omit.test(entry.name)){requireOK(!includeIgnored,"changed");excluded++;continue;}
            if(entry.isDirectory()){
                await inspect(file,true);await walk(file,name+"/");continue;
            }
            if(include&&!include.has(name)){excluded++;continue;}
            parts(name);
            const stat=await inspect(file,false);
            bytes+=stat.size;
            requireOK(bytes<=limit&&files.length<maxFiles,"size");
            files.push({name,size:stat.size,hash:await hashFile(file)});
        }
    }
    await walk(cwd,"");
    files.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    const plan={files,hash:digest(JSON.stringify(files)),bytes,git,branch,excluded};
    validate(plan);return plan;
}
class Stream{
    constructor(cwd,plan){
        validate(plan);
        this.cwd=cwd;this.plan=plan;this.index=0;this.offset=0;this.seq=0;
    }
    async read(seq){
        requireOK(!this.locked&&seq===this.seq&&this.index<this.plan.files.length,"sequence");
        this.locked=true;
        const buffer=Buffer.alloc(block);
        let cursor=0,count=0;
        while(this.index<this.plan.files.length&&cursor<block&&++count<=256){
            const row=this.plan.files[this.index],file=path.join(this.cwd,...parts(row.name));
            const length=Math.min(block-cursor,row.size-this.offset);
            const stat=await inspect(file,false);requireOK(stat.size===row.size,"changed");
            if(length){
                const h=await f.open(file,"r");
                try{requireOK((await h.read(buffer,cursor,length,this.offset)).bytesRead===length,"changed");}
                finally{await h.close();}
            }
            this.offset+=length;cursor+=length;
            if(this.offset===row.size){this.index++;this.offset=0;}
        }
        this.locked=false;this.seq++;
        return {seq,data:buffer.subarray(0,cursor).toString("base64"),done:this.index===this.plan.files.length};
    }
}
async function destination(projects,root,name){
    requireOK(projects.roots.includes(root)&&safeName(name)&&!/^(?:DevSync|LegacyResearch.*|tests?|PaintNET-BgremBuild)$|backup|archive/i.test(name),"destination");
    await inspect(root,true);
    const file=path.join(root,name);
    requireOK(!fs.existsSync(file),"exists");
    return file;
}
class Receiver extends Stream{
    static async start(projects,root,name,plan){
        validate(plan);
        const dest=await destination(projects,root,name);
        const stage=path.join(root,".harbor-"+crypto.randomUUID());
        await f.mkdir(stage,{mode:0o700});
        return Object.assign(new Receiver(stage,plan),{dest,root,projects,name});
    }
    async write({seq,data,done}){
        requireOK(!this.locked&&this.index<this.plan.files.length&&seq===this.seq&&typeof data==="string"&&data.length<=block*4/3,"sequence");
        this.locked=true;
        const buffer=Buffer.from(data,"base64");
        let cursor=0,count=0;
        while(this.index<this.plan.files.length&&cursor<block&&++count<=256){
            const row=this.plan.files[this.index],names=parts(row.name);
            const length=Math.min(block-cursor,row.size-this.offset);
            requireOK(cursor+length<=buffer.length);
            let dir=this.cwd;
            await inspect(dir,true);
            for(const segment of names.slice(0,-1)){
                dir=path.join(dir,segment);
                if(!fs.existsSync(dir))await f.mkdir(dir);
                await inspect(dir,true);
            }
            const file=path.join(dir,names.at(-1));
            if(this.offset)requireOK((await inspect(file,false)).size===this.offset);
            const h=await f.open(file,this.offset?"r+":"wx",0o600);
            try{if(length)requireOK((await h.write(buffer,cursor,length,this.offset)).bytesWritten===length);}
            finally{await h.close();}
            cursor+=length;this.offset+=length;
            if(this.offset===row.size){this.index++;this.offset=0;}
        }
        requireOK(cursor===buffer.length&&done===(this.index===this.plan.files.length),"sequence");
        this.seq++;this.locked=false;
    }
    async finish(){
        requireOK(!this.locked&&this.index===this.plan.files.length,"incomplete");
        this.locked=true;
        requireOK((await snapshot(this.cwd,true)).hash===this.plan.hash,"changed");
        await destination(this.projects,this.root,this.name);
        await f.rename(this.cwd,this.dest);
        this.committed=true;
        requireOK(this.projects.allowed(this.dest),"destination");
        return this.dest;
    }
    async discard(){
        // Only this operation's private, never-published staging directory.
        if(this.committed||path.dirname(this.cwd)!==this.root||!/^\.harbor-[a-f0-9-]{36}$/.test(path.basename(this.cwd)))return;
        await inspect(this.cwd,true);
        await f.rm(this.cwd,{recursive:true,force:true,maxRetries:3});
    }
}
module.exports={snapshot,Stream,Receiver,destination,digest,requireOK,validate,block};
