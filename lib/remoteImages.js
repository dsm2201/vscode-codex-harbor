"use strict";

const path=require("node:path"),fs=require("node:fs/promises"),crypto=require("node:crypto");
const win=path.win32;
const MAX=8*1024*1024, TOTAL=24*1024*1024, FILES=32;
const ext=/\.(png|jpe?g|gif|webp)$/i;
const localName=/^[a-f0-9]{32}-[a-zA-Z0-9._-]{1,48}\.(?:png|jpe?g|gif|webp)$/i;
const hash=(...parts)=>{
    const h=crypto.createHash("sha256");
    for(const v of parts)h.update(v);
    return h.digest("hex").slice(0,32);
};
function inside(root,target){
    const rel=win.relative(root,target);
    return !!rel&&!win.isAbsolute(rel)&&rel!==".."&&!rel.startsWith("..\\");
}
function raster(raw,cwd){
    if(typeof raw!=="string"||raw.length>1024||!ext.test(raw)||!cwd)return;
    const source=String(cwd).replaceAll("/","\\");
    if(!/^[a-z]:\\/i.test(source))return;
    let value;
    try{value=decodeURIComponent(raw);}catch{return;}
    value=value.replace(/^file:\/\/\/(?=[a-z]:\/)/i,"").replace(/^\/(?=[a-z]:\/)/i,"").replaceAll("/","\\");
    if(value.startsWith(".\\"))value=value.slice(2);
    const absolute=/^[a-z]:\\/i.test(value);
    const pieces=(absolute?value.slice(3):value).split("\\");
    if(!ext.test(value)||pieces.some(s=>!s||/[<>:"|?*\x00-\x1f]|[. ]$/.test(s)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)))return;
    const target=absolute?value:win.join(source,value);
    // Some Desk conversations produce screenshots for an adjacent project.
    // Permit only explicit output directories there. Never follow UNC paths,
    // device names, traversal, other project files or arbitrary user directories.
    const parent=win.dirname(source);
    if(!inside(source,target)&&!(parent!==win.parse(parent).root&&inside(parent,target)&&
        /^[^\\]+\\(?:previews?|screenshots?|artifacts|test-results|snapshots?)\\/i.test(win.relative(parent,target))))return;
    return target;
}
function isImage(bytes,format){
    if(bytes.length<12)return false;
    switch(format){
    case "png":return bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a";
    case "jpg":case "jpeg":return bytes.subarray(0,3).toString("hex")==="ffd8ff";
    case "gif":return /^GIF8[79]a$/.test(bytes.subarray(0,6).toString("latin1"));
    case "webp":return bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP";
    default:return false;
    }
}
async function prune(dir){
    const now=Date.now(),files=[];
    for(const e of await fs.readdir(dir,{withFileTypes:true})){
        if(!e.isFile()||!localName.test(e.name))continue;
        const dest=path.join(dir,e.name);
        const info=await fs.lstat(dest).catch(()=>null);
        if(info?.isFile())files.push({dest,at:info.mtimeMs,size:info.size});
    }
    let sum=0;
    for(const f of files.sort((a,b)=>b.at-a.at)){
        sum+=f.size;
        if(now-f.at>48*3600000||sum>128*1024*1024&&now-f.at>600000)await fs.unlink(f.dest).catch(()=>{});
    }
}
function targets(text){
    // Work on rendered Markdown destinations only. Preserve examples in code,
    // streaming prose, user prompts and non-image links verbatim.
    const matches=[],rx=/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60|\]\(\s*(?:<([^>\r\n]{1,1024})>|((?:[^()\r\n]|\([^()\r\n]{0,100}\)){1,1024}?))\s*\)/g;
    for(const m of text.matchAll(rx)){
        const value=m[1]||m[2];
        if(!value||!ext.test(value)||/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(value))continue;
        matches.push({start:m.index+m[0].indexOf(value),value});
    }
    return matches;
}

// Hold only an unfinished Markdown destination. A closing parenthesis
// inside a file name can precede the end of the actual link by many tokens.
function partialLink(text){
    const start=text.lastIndexOf("](");
    if(start>=0&&text.length-start<=1026){
        let depth=1;
        for(let i=start+2;i<text.length&&depth;i++){
            if(text[i]==="\n"||text[i]==="\r"){depth=0;break;}
            if(text[i]==="(")depth++;
            if(text[i]===")")depth--;
        }
        if(depth)return start;
    }
    return text.endsWith("]")?text.length-1:-1;
}

class RemoteImages{
    constructor(dir,host,request){
        this.dir=path.join(dir,"desk-previews",host);
        this.request=request;
        this.queue=new Map();
        this.tail=new Map();
        this.active=new Map();
        this.closed=false;
    }
    close(){this.closed=true;this.tail.clear();this.active.clear();}
    async get(method,target,limit){
        if(this.closed||Date.now()>limit)throw Error("preview unavailable");
        const response=await this.request(method,{path:target},Math.max(1,Math.min(4500,limit-Date.now())));
        if(response.error||!response.result)throw Error("preview unavailable");
        return response.result;
    }
    async read(target,budget){
        const {dir}=this;
        if(!this.prepared){
            this.prepared=fs.mkdir(dir,{recursive:true}).then(async()=>{
                if(!(await fs.lstat(dir)).isDirectory()||!(await fs.lstat(path.dirname(dir))).isDirectory())throw Error("invalid cache");
                await prune(dir);
            });
        }
        await this.prepared;
        const meta=name=>{
            if(!budget.stats.has(name))budget.stats.set(name,this.get("fs/getMetadata",name,budget.until));
            return budget.stats.get(name);
        };
        // Inspect ancestors in order before asking Windows to traverse them.
        const dirs=[];
        for(let d=win.dirname(target);win.dirname(d)!==d;d=win.dirname(d))dirs.unshift(d);
        for(const d of dirs){
            const s=await meta(d);
            if(!s.isDirectory||s.isSymlink!==false)throw Error("invalid folder");
        }
        const file=await meta(target),n=file.sizeBytes;
        if(!file.isFile||file.isSymlink!==false||!Number.isSafeInteger(n)||n<12||n>MAX||n>budget.left)throw Error("invalid preview");
        budget.left-=n;
        const {dataBase64}=await this.get("fs/readFile",target,budget.until);
        if(typeof dataBase64!=="string"||dataBase64.length!==4*Math.ceil(n/3))throw Error("invalid length");
        const bytes=Buffer.from(dataBase64,"base64"),format=ext.exec(target)[1].toLowerCase();
        if(bytes.length!==n||!isImage(bytes,format)||this.closed)throw Error("invalid image");
        const base=win.parse(target).name.replace(/[^a-zA-Z0-9._-]/g,"_").slice(0,48)||"preview";
        const dest=path.join(dir,hash(target,bytes)+"-"+base+"."+format);
        try{await fs.writeFile(dest,bytes,{flag:"wx",mode:0o600});}
        catch(e){
            if(e.code!=="EEXIST")throw e;
            const s=await fs.lstat(dest);
            if(!s.isFile()||s.size!==n||!(await fs.readFile(dest)).equals(bytes))throw Error("cache mismatch");
            await fs.utimes(dest,new Date(),new Date()).catch(()=>{});
        }
        return dest.replaceAll("\\","/");
    }
    async render(entries,cwd){
        const edits=[],jobs=new Map();
        const budget={left:TOTAL,stats:new Map(),until:Date.now()+6500};
        for(const item of entries){
            const field=item?.type==="imageView"?"path":item?.type==="imageGeneration"?"savedPath":item?.type==="agentMessage"?"text":null;
            if(!field||typeof item[field]!=="string")continue;
            const raw=item[field];
            const list=field==="text"?(raw.includes("](")?targets(raw):[]):raster(raw,cwd)?[{start:0,value:raw}]:[];
            if(!list.length)continue;
            edits.push({item,field,list});
            for(const ref of list){
                ref.path=raster(ref.value,cwd);
                if(ref.path&&!jobs.has(ref.path)&&jobs.size<FILES)jobs.set(ref.path,null);
            }
        }
        if(!edits.length)return;
        const todo=[...jobs.keys()];
        const worker=async()=>{
            while(todo.length&&!this.closed){
                const target=todo.shift();
                let job=this.active.get(target);
                if(!job||job.until<Date.now()){
                    job={until:Infinity};
                    job.task=this.read(target,budget).then(file=>{
                        job.until=Date.now()+3500;
                        if(this.active.size>128)this.active.delete(this.active.keys().next().value);
                        return file;
                    }).catch(()=>{this.active.delete(target);return null;});
                    this.active.set(target,job);
                }
                jobs.set(target,await job.task);
            }
        };
        await Promise.all([worker(),worker(),worker()]);
        for(const {item,field,list} of edits){
            for(const {value,start,path:target} of list.reverse()){
                // Do not fall back to a possibly unrelated file on this PC.
                const display=jobs.get(target)||path.join(this.dir,"unavailable-"+hash(value)+win.extname(value)).replaceAll("\\","/");
                item[field]=item[field].slice(0,start)+display+item[field].slice(start+value.length);
                if(field!=="text"&&typeof item[field+"Uri"]==="string"&&item[field+"Uri"].startsWith("file:"))
                    item[field+"Uri"]=require("node:url").pathToFileURL(display).href;
            }
        }
    }
    async transform(message,cwd,method=message.method){
        const p=message.params||message.result;
        if(!p||!cwd)return;
        if(method==="turn/started")this.active.clear();
        if(method==="item/agentMessage/delta"&&typeof p.delta==="string"){
            const k=p.threadId+"/"+p.itemId;
            let text=(this.tail.get(k)?.delta||"")+p.delta;
            this.tail.delete(k);
            const partial=partialLink(text);
            if(partial!==-1){
                this.tail.set(k,{...p,delta:text.slice(partial)});
                text=text.slice(0,partial);
            }
            if(!text.includes("](")){p.delta=text;return;}
            const item={type:"agentMessage",text};
            await this.render([item],cwd);
            p.delta=item.text;
            return;
        }
        if(method==="item/completed"||method==="item/started"){
            this.tail.delete(p.threadId+"/"+p.item?.id);
            return this.render([p.item],cwd);
        }
        if(method==="turn/completed"||method==="thread/closed"){
            for(const k of this.tail.keys())if(k.startsWith(p.threadId+"/"))this.tail.delete(k);
        }
        const turns=p.thread?.turns||(method==="thread/turns/list"?p.data:null);
        if(Array.isArray(turns))return this.render((method==="thread/turns/list"?turns:turns.slice().reverse()).flatMap(t=>t.items||[]),cwd);
        if(p.turn?.items)return this.render(p.turn.items,cwd);
    }
    forward(thread,cwd,message,emit,method=message.method){
        // RPC replies to our metadata/byte requests bypass this queue. Only the
        // originating thread waits for its own image, never a neighbouring chat.
        const p=message.params;
        if(method==="item/agentMessage/delta"&&typeof p?.delta==="string"&&!this.closed&&
            !this.queue.has(thread)&&!p.delta.includes("]")&&!this.tail.has(thread+"/"+p.itemId)){
            emit(message);
            return;
        }
        const task=(this.queue.get(thread)||Promise.resolve()).then(async()=>{
            if(this.closed){
                if(message.id!==undefined&&!message.method)emit({id:message.id,error:{code:-32000,message:"Подключение закрыто."}});
                return;
            }
            if(method==="item/completed"){
                const p=message.params,fragment=this.tail.get(thread+"/"+p?.item?.id);
                if(fragment)emit({method:"item/agentMessage/delta",params:fragment});
            }
            try{await this.transform(message,cwd,method);}catch{}
            if(!this.closed||!message.method)emit(message);
        });
        this.queue.set(thread,task);
        task.finally(()=>{if(this.queue.get(thread)===task)this.queue.delete(thread);});
    }
}
module.exports={RemoteImages,raster,isImage,targets};
