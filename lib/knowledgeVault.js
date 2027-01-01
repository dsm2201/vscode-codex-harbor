"use strict";
const path=require("node:path"),fs=require("node:fs"),{randomUUID}=require("node:crypto");
const {load,save}=require("./model");
const {safeFile,same,nameOk}=require("./skillRoutes");
const {sources,hash,topicOk,validated,buildRecords}=require("./knowledgeSource");
const {KnowledgeIndex}=require("./knowledgeIndex");

const folders={home:"",place:"Группы",device:"Компьютеры",specialist:"Специалисты",project:"Проекты",decision:"Решения",incident:"События"};
const label={home:"Карта",place:"Группа",device:"Компьютер",specialist:"Специалист",project:"Проект",decision:"Решение",incident:"Событие"};
const rel=d=>(folders[d.kind]?folders[d.kind]+"/":"")+d.id+".md";
const stamp=d=>new Date(d).toISOString();
const regularDir=dir=>{
    const st=fs.lstatSync(dir);
    if(!st.isDirectory()||st.isSymbolicLink()||!same(fs.realpathSync.native(dir),dir))throw Error("directory");
};
function checked(dir){
    if(!fs.existsSync(dir))fs.mkdirSync(dir);
    regularDir(dir);
}
function format(row,rows){
    const link=id=>{
        const target=rows.get(id);
        if(!target)return "";
        return "- [["+rel(target).slice(0,-3)+"|"+target.title+"]]";
    };
    return ["---","harbor: "+row.id,"type: "+label[row.kind],"updated: "+stamp(row.updated),
        ...(row.topic?["topic: "+row.topic]:[]),"---","","# "+row.title,"",row.body,"",
        ...(row.links.length?["## Связи","",...row.links.map(link).filter(Boolean),""]:[]),
        "---","Сформировано Harbor. Добавляйте свои записи отдельно или через раздел «Знания».",""].join("\n");
}
function atomic(file,text,previous){
    if(!previous){
        fs.writeFileSync(file,text,{flag:"wx",mode:0o600});
        return;
    }
    const tmp=file+"."+randomUUID()+".tmp";
    try{
        fs.writeFileSync(tmp,text,{flag:"wx",mode:0o600});
        if(!safeFile(file,1024*1024)||hash(fs.readFileSync(file,"utf8"))!==previous)throw Error("conflict");
        fs.renameSync(tmp,file);
    }finally{fs.rmSync(tmp,{force:true});}
}
// Single writer across the trusted phone process and any number of VS Code
// windows. No work is retried in the request that lost the lock.
function exclusive(dir,fn){
    fs.mkdirSync(dir,{recursive:true});
    const lock=path.join(dir,"write.lock");
    if(safeFile(lock,1024)&&Date.now()-fs.statSync(lock).mtimeMs>600000){
        const {pid}=load(lock,{});
        if(Number.isSafeInteger(pid)&&pid>0)try{process.kill(pid,0);}catch(e){if(e.code==="ESRCH")fs.unlinkSync(lock);}
    }
    fs.writeFileSync(lock,JSON.stringify({pid:process.pid}),{flag:"wx",mode:0o600});
    try{return fn();}finally{fs.unlinkSync(lock);}
}
function approved(selected,available){
    if(!Array.isArray(selected)||selected.length>96)throw Error("topics");
    return [...new Set(selected)].map(topic=>{
        const source=available.find(x=>x.topic===topic);
        if(!source||!topicOk(topic))throw Error("topic");
        return {topic,fingerprint:source.fingerprint};
    });
}
class KnowledgeVault{
    constructor(dir,roles,readSources=sources){
        this.dir=path.join(dir,"knowledge");
        this.settings=path.join(this.dir,"config.json");
        this.catalog=path.join(this.dir,"catalog.json");
        this.manual=path.join(this.dir,"events.json");
        this.roles=roles;
        this.readSources=readSources;
    }
    config(){return load(this.settings,null);}
    verify(c){
        regularDir(c.path);
        const marker=path.join(c.path,".harbor-vault.json");
        if(!safeFile(marker,1024)||load(marker,null)?.id!==c.id)throw Error("marker");
    }
    // Called only by the native desktop folder picker, never from a web client.
    enable(folder,topics){
        if(!path.isAbsolute(folder)||/^(?:\\\\|\/\/)/.test(folder)||folder===path.parse(folder).root)throw Error("path");
        const dest=path.resolve(folder);
        const selected=approved(topics,this.readSources());
        exclusive(this.dir,()=>{
            if(this.config())throw Error("configured");
            regularDir(path.dirname(dest));
            for(let d=path.dirname(dest);;d=path.dirname(d)){
                if([".obsidian",".git",".harbor-vault.json"].some(s=>fs.existsSync(path.join(d,s))))throw Error("nested");
                if(d===path.dirname(d))break;
            }
            checked(dest);
            if(fs.readdirSync(dest).length)throw Error("not empty");
            const c={id:randomUUID(),path:dest,enabled:true,visual:false,selected};
            fs.writeFileSync(path.join(dest,".harbor-vault.json"),JSON.stringify({id:c.id}),{flag:"wx",mode:0o600});
            save(this.settings,c);
        });
        return this.refresh(true);
    }
    change(p){
        const onlyHiding=p.visual===false&&p.enabled===undefined&&p.topics===undefined&&p.places===undefined;
        exclusive(this.dir,()=>{
            const c=this.config();
            if(!c)throw Error("disabled");
            const wasVisible=c.visual;
            if(p.enabled===false){c.enabled=false;c.visual=false;}
            else if(onlyHiding)c.visual=false;
            else{
                this.verify(c);
                if(p.enabled===true)c.enabled=true;
                if(p.topics!==undefined)c.selected=approved(p.topics,this.readSources());
                if(p.places!==undefined){
                    if(!Array.isArray(p.places)||p.places.length>24||p.places.some(x=>
                        typeof x.device!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(x.device)||
                        typeof x.place!=="string"||!/^[\p{L}0-9 -]{0,36}$/u.test(x.place)))throw Error("places");
                    c.places=p.places.map(({device,place})=>({device,place:place.trim()}));
                }
                if(typeof p.visual==="boolean")c.visual=p.visual;
            }
            save(this.settings,c);
            if(wasVisible&&!c.visual)try{
                this.verify(c);
                require("./knowledgeMap").hide(this,c.path);
            }catch{/* Turning visualization off must also work with the drive unplugged. */}
        });
        if(onlyHiding)return;
        this.close();
        return this.refresh(true);
    }
    record({topic,key,fields,links=[],expected}){
        if(!topicOk(topic)||!nameOk(key)||key.length>48||!Array.isArray(links)||links.length>8)throw Error("key");
        fields=validated(key,fields);
        exclusive(this.dir,()=>{
            const c=this.config();
            if(!c?.enabled)throw Error("disabled");
            this.verify(c);
            const rows=load(this.manual,[]),prior=rows.find(x=>x.key===key&&x.topic===topic);
            const entries=load(this.catalog,{}).rows||[];
            if(!links.every(id=>entries.some(d=>d.id===id))||rows.length>=512&&!prior)throw Error("limit");
            const item={topic,key,fields,links:[...new Set(links)]};
            if(prior&&hash(prior)===hash(item))return;
            if((prior?hash(prior):null)!==(expected||null))throw Error("conflict");
            if(prior)this.backup("event-"+topic+"--"+key,JSON.stringify(prior));
            save(this.manual,[...rows.filter(x=>x!==prior),item]);
        });
        return this.refresh(true);
    }
    backup(id,raw){
        const dir=path.join(this.dir,"history");
        checked(dir);
        const file=path.join(dir,id+"-"+hash(raw).slice(0,20)+".txt");
        if(!fs.existsSync(file))fs.writeFileSync(file,raw,{flag:"wx",mode:0o600});
        else if(!safeFile(file,1024*1024)||hash(fs.readFileSync(file,"utf8"))!==hash(raw))throw Error("history");
    }
    sync(c,old){
        this.verify(c);
        const available=c.selected.length?this.readSources():[];
        const active=available.filter(s=>c.selected.some(a=>a.topic===s.topic&&a.fingerprint===s.fingerprint));
        const manual=load(this.manual,[]);
        const {rows,issues,duplicates}=buildRecords(active,manual,this.roles(),c.places);
        for(const a of c.selected)if(!active.some(s=>s.topic===a.topic))issues.push(a.topic+" · источник изменился или недоступен");
        const all=new Map(rows.map(d=>[d.id,d])),previous=new Map((old?.rows||[]).map(d=>[d.id,d]));
        const saved={...old?.saved},accepted=[],changed=[];
        const at=Date.now();
        for(const folder of Object.values(folders))if(folder)checked(path.join(c.path,folder));
        // Hash only generated bytes. A manual edit, symlink or deleted file
        // is neither ingested nor overwritten, even if its name looks valid.
        for(const d of rows){
            const name=rel(d),file=path.join(c.path,name);
            const before=saved[name],prior=previous.get(d.id);
            d.updated=prior?.updated||at;
            try{
                let text=format(d,all);
                const exists=fs.lstatSync(file,{throwIfNoEntry:false});
                if(exists&&!safeFile(file,1024*1024))throw Error("unsafe");
                const raw=exists?fs.readFileSync(file,"utf8"):null;
                if(raw===null&&before||raw!==null&&hash(raw)!==before)throw Error("manual");
                if(text!==raw){
                    d.updated=at;text=format(d,all);
                    if(raw!==null)this.backup(d.id,raw);
                    atomic(file,text,before);
                    saved[name]=hash(text);
                    changed.push(d.id);
                }
                accepted.push(d);
            }catch{issues.push(name+" · файл изменён вручную или недоступен");}
        }
        const ok=new Set(accepted.map(d=>d.id));
        for(const d of accepted)d.links=d.links.filter(k=>ok.has(k));
        for(const d of accepted.filter(d=>d.kind==="incident")){
            const event=manual.find(m=>m.topic===d.topic&&m.key===d.key);
            d.edit={fields:event.fields,links:event.links.filter(k=>ok.has(k)),expected:hash(event)};
        }
        const result={id:c.id,selection:hash(c.selected),at,rows:accepted,saved,duplicates,issues,changed,
            history:[...(changed.length?[{at,count:changed.length,items:changed.slice(0,16)}]:[]),...(old?.history||[])].slice(0,40)};
        save(this.catalog,result);
        return result;
    }
    // Keep scheduled filesystem work off both the speech transport and the
    // extension host. A short-lived worker exits after a single verified scan.
    maintain(){
        if(this.maintenance)return this.maintenance;
        const c=this.config();
        if(!c?.enabled){this.close();return;}
        if(this.readSources!==sources)return this.refresh();
        const stat=fs.statSync(this.catalog,{throwIfNoEntry:false});
        if(stat&&Date.now()-stat.mtimeMs<55000)return;
        const {Worker}=require("node:worker_threads");
        const worker=new Worker(path.join(__dirname,"knowledgeWorker.js"),{
            workerData:{dir:path.dirname(this.dir),id:c.id},execArgv:[]
        });
        this.maintenance=new Promise(resolve=>{
            let ok=false;
            worker.once("message",result=>{ok=result===true;});
            worker.once("error",()=>{ok=false;});
            worker.once("exit",code=>resolve(ok&&code===0));
        }).finally(()=>{this.maintenance=null;});
        return this.maintenance;
    }
    refresh(force=false,maxAge=60000){
        const c=this.config();
        if(!c?.enabled){this.close();return null;}
        let data=load(this.catalog,null);
        const current=v=>v?.id===c.id&&v.selection===hash(c.selected);
        if(!current(data))data=null;
        let offline=false;
        if(force||!data||!this.maintenance&&Date.now()-data.at>maxAge){
            try{
                data=exclusive(this.dir,()=>{
                    if(hash(this.config())!==hash(c))throw Error("changed");
                    const last=load(this.catalog,null);
                    if(!force&&current(last)&&Date.now()-last.at<maxAge)return last;
                    return this.sync(c,last?.id===c.id?last:null);
                });
            }catch(e){
                if(!data||force)throw e;
                offline=true;
            }
        }
        if(!this.index||this.at!==data.at){
            this.close();
            this.index=new KnowledgeIndex(data.rows);
            this.at=data.at;
        }
        return {...data,offline};
    }
    status(desktop=false){
        const c=this.config();
        let data,unavailable=false;
        try{data=this.refresh();}catch{unavailable=true;}
        let available,sourceError=false;
        if(desktop)try{
            available=this.readSources().map(({topic,title,device,devices,values})=>({topic,title,devices:devices||[device],device,count:values.size}));
        }catch{sourceError=true;}
        const rows=data?.rows||[];
        return {configured:!!c,enabled:!!c?.enabled,visual:!!c?.visual,path:desktop?c?.path:undefined,
            selected:c?.selected.map(s=>s.topic),available,sourceError,places:desktop?c?.places:undefined,offline:!!data?.offline||unavailable,
            topics:rows.filter(d=>d.kind==="project").map(d=>d.topic),count:rows.length,
            decisions:rows.filter(d=>["decision","incident"].includes(d.kind)).length,at:data?.at,
            engine:this.index?.db?"SQLite FTS5":"Локальный поиск",issues:data?.issues||[],history:data?.history?.slice(0,8)||[],
            duplicates:data?.duplicates?.length||0};
    }
    search(text,options={}){
        const data=this.refresh();
        if(!data)return {hits:[],graph:{nodes:[],edges:[]}};
        const result=this.index.search(text,options);
        if(options.context)result.scope=hash([data.id,data.selection,data.rows
            .filter(d=>!options.topics||options.topics.includes(d.topic)).map(d=>[d.id,d.updated])]);
        if(!data.offline&&result.hits.length&&text.trim()&&this.config()?.visual&&options.visual!==false)
            try{require("./knowledgeMap").present(this,result.graph,data.rows);}catch{result.visualError=true;}
        return {...result,at:data.at,offline:data.offline};
    }
    close(){this.index?.close();this.index=null;this.at=0;}
}
module.exports={KnowledgeVault,exclusive,rel,regularDir,atomic};
