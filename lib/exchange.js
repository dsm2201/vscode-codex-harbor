"use strict";
// Only files deliberately put in a chat's exchange directory are visible.
// No filesystem path crosses the wire as input. A partial upload stays in RAM.
const path=require("node:path"),fs=require("node:fs");
const {createHash,randomUUID}=require("node:crypto");
const {same,safeFile}=require("./skillRoutes");
const size=16*1024*1024,block=192*1024;
const hash=data=>createHash("sha256").update(data).digest("hex");
function check(value,msg){if(!value)throw Error(msg||"Проверьте файл и обновите список обмена.");}
function nameOK(name){
    return typeof name==="string"&&/^[\p{L}\d_()-][\p{L}\d _().+-]{0,102}\.[a-z\d]{1,9}$/iu.test(name)&&
        !/^(?:con|nul|aux|prn|com\d|lpt\d) *(?:\.|$)/i.test(name)&&
        !/\.(?:exe|com|bat|cmd|ps1|reg|scr|hta|lnk|url|vbs|js|dll|msi|scf|wsf|cpl|pif|appref-ms|jar|msp|inf|vbe|wsh|website|jse|chm|application|gadget|sct|iso|vhdx?|img|msc|library-ms|search-ms)$/i.test(name);
}
function directory(dir,id){
    check(typeof id==="string"&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)&&dir&&path.isAbsolute(dir));
    for(const segment of ["","Exchange",id.toLowerCase()]){
        if(segment)dir=path.join(dir,segment);
        if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700,recursive:!segment});
        const s=fs.lstatSync(dir);
        check(s.isDirectory()&&!s.isSymbolicLink()&&same(dir,fs.realpathSync.native(dir)));
    }
    return dir;
}
class Exchange{
    constructor(root){this.root=root;this.pending=new Map();}
    disconnect(client){for(const [k,v] of this.pending)if(v.client===client)this.pending.delete(k);}
    expire(key){
        const remaining=this.pending.get(key)?.until-Date.now();
        if(remaining>0)setTimeout(()=>this.expire(key),remaining).unref();
        else this.pending.delete(key);
    }
    handle(client,{threadId:id,op,name,bytes,digest,offset,part,token}){
        const now=Date.now();
        for(const [k,v] of this.pending)if(v.until<=now||v.client.destroyed)this.pending.delete(k);
        const dir=directory(this.root,id);
        const list=()=>fs.readdirSync(dir).filter(nameOK).filter(n=>safeFile(path.join(dir,n),size))
            .map(name=>({name,bytes:fs.statSync(path.join(dir,name)).size}));
        if(op==="list")return {dir,files:list().slice(0,100),size,block};
        if(op==="append"){
            const p=this.pending.get(token);
            check(p&&p.client===client&&p.id===id&&p.pos===offset&&typeof part==="string"&&
                part.length<=block*4/3&&part.length>0&&part.length%4===0);
            const data=Buffer.from(part,"base64");
            check(data.toString("base64")===part&&data.length===Math.min(block,p.bytes-offset));
            p.parts.push(data);p.pos+=data.length;p.until=now+120000;
            if(p.pos!==p.bytes)return {offset:p.pos};
            this.pending.delete(token);
            const output=Buffer.concat(p.parts);
            check(hash(output)===p.digest);
            const items=list();
            check(items.length<100&&items.reduce((a,x)=>a+x.bytes,0)+p.bytes<=64*1024*1024,
                "Освободите место в папке обмена чата.");
            const file=path.join(dir,p.name);
            // Exclusive create also rejects races, existing links and case aliases.
            const fd=fs.openSync(file,"wx",0o600);
            try{fs.writeFileSync(fd,output);}finally{fs.closeSync(fd);}
            return {offset:p.pos,file,digest:p.digest};
        }
        check(nameOK(name),"Выберите обычный документ с коротким именем и расширением.");
        const file=path.join(dir,name);
        if(op==="begin"){
            check(!fs.existsSync(file),"Файл с этим именем уже есть. Выберите другое имя.");
            check(Number.isSafeInteger(bytes)&&bytes>0&&bytes<=size&&typeof digest==="string"&&/^[a-f0-9]{64}$/.test(digest));
            check(this.pending.size<4,"Дождитесь завершения других передач.");
            const key=randomUUID();
            this.pending.set(key,{client,id,bytes,name,digest,parts:[],pos:0,until:now+120000});
            this.expire(key);
            return {token:key,block};
        }
        check(op==="read"&&safeFile(file,size)&&Number.isSafeInteger(offset)&&offset>=0&&offset%block===0);
        const fd=fs.openSync(file,"r");
        try{
            const s=fs.fstatSync(fd),stat=fs.lstatSync(file);
            check(s.isFile()&&s.nlink===1&&s.ino===stat.ino&&s.dev===stat.dev&&safeFile(file,size)&&offset<s.size);
            const data=Buffer.alloc(Math.min(s.size-offset,block));
            check(fs.readSync(fd,data,0,data.length,offset)===data.length);
            return {part:data.toString("base64"),bytes:s.size,digest:offset===0?hash(fs.readFileSync(fd)):undefined};
        }finally{fs.closeSync(fd);}
    }
}
module.exports={Exchange,nameOK,hash,block,size};
