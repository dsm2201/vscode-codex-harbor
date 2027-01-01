"use strict";
const path=require("node:path"),fs=require("node:fs");
const {load,save}=require("./model");
const {hash,topicOk}=require("./knowledgeSource");
const {plain}=require("./specialistCard");
const {same}=require("./skillRoutes");
const {organize}=require("./threadHistory");
const valid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const pin=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
function label(text,n){
    try{return plain(text,n).replace(/[<>{}|\x60[\]#]/g," ").trim();}catch{return "";}
}
function identity(host,profile,group){
    const s=hash([host,profile,group]);
    return [s.slice(0,8),s.slice(8,12),"5"+s.slice(13,16),"a"+s.slice(17,20),s.slice(20,32)].join("-");
}
const dirOf=dir=>path.join(dir,"directory");
function loadPages(dir){
    const folder=dirOf(dir);
    if(!fs.existsSync(folder))return [];
    return fs.readdirSync(folder).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).sort()
        .map(n=>load(path.join(folder,n),null)).filter(Boolean);
}
function suppressed(dir){return load(path.join(dir,"excluded.json"),[]);}
function exclude(dir,key,remove=true){
    const file=path.join(dir,"excluded.json");
    const keys=new Set(suppressed(dir));
    if(remove)keys.add(key);else keys.delete(key);
    save(file,[...keys]);
}
// The editable file stays intact. A verified family can inherit one manual
// card. Archived rows never become fallback recipients.
function directory(dir,manual,hidden=false){
    manual??=load(path.join(dir,"roles.json"),[]);
    const pages=loadPages(dir);
    if(!pages.length)return hidden?[]:manual;
    const excluded=new Set(suppressed(dir));
    const result=hidden?[]:manual.filter(r=>!pages.some(p=>p.host===r.host));
    for(const {host,device,profile,rows} of pages){
        for(const row of rows){
            const autoKey=identity(host,profile,row.group);
            if(excluded.has(autoKey)!==hidden)continue;
            const bindings=manual.filter(r=>r.host===host&&r.profile===profile&&same(r.cwd,row.cwd)&&
                (r.id===row.id||row.members.includes(r.id)||hash(r.id)===row.group));
            const old=bindings.find(r=>r.id===row.id)||bindings.length===1&&bindings[0];
            const title=row.title,project=row.project;
            const name=title.slice(0,48).trim()||"Чат";
            const role=old?{...old,id:row.id,title}:{key:autoKey,name,host,profile,id:row.id,title,cwd:row.cwd,
                aliases:[],description:project?"Проект · "+project:"",instructions:"",boundaries:"",topics:row.topics,
                choice:null,reveal:false,automatic:true};
            // Volatile evidence must not invalidate receipts, handoff fences,
            // or opt-in settings in the middle of a running job.
            Object.defineProperty(role,"chat",{value:{autoKey,device,project,skills:row.skills,learned:row.learned,
                decisions:row.decisions,versions:row.members.length-1,external:row.external||0}});
            result.push(role);
        }
    }
    return result.sort((a,b)=>a.key.localeCompare(b.key));
}
function summary(r){
    if(!r.chat)return r.name;
    return [r.title,r.chat.device,r.name!==r.title?r.name:""].filter(Boolean).join(" · ");
}
async function scan(h,check){
    const rows=[],seen=new Set(),host=h.spec.id,device=label(h.spec.name,64)||"ПК";
    let cursor=null,profile;
    do{
        check();
        const page=await h.specialists(cursor,profile);
        check();
        if(!pin(page?.profile)||profile&&profile!==page.profile||!Array.isArray(page.data))throw Error("profile");
        profile=page.profile;
        for(const t of page.data){
            if(!valid(t.id)||!pin(t.group)||!t.cwd||typeof t.cwd!=="string"||t.archived||t.ephemeral||
                t.family&&t.family.group!==t.group)throw Error("invalid chat");
            rows.push({...t,host});
        }
        cursor=page.next;
        if(cursor&&(seen.has(cursor)||typeof cursor!=="string"||cursor.length>4096||seen.size>=256))throw Error("cursor");
        seen.add(cursor);
    }while(cursor);
    const organized=organize(rows),heads=organized.filter(t=>!t.prior);
    const prior=new Map();
    for(const t of organized)if(t.prior&&t.currentId){
        if(!prior.has(t.currentId))prior.set(t.currentId,[]);
        prior.get(t.currentId).push(t);
    }
    const grouped=new Map();
    for(const t of heads){
        if(grouped.has(t.group))throw Error("ambiguous head");
        const project=label(t.project,80);
        const title=label(t.title,100)||project||"Чат";
        const skills=(t.skills||[]).filter(topicOk).slice(0,16);
        const versions=[t,...(prior.get(t.id)||[]).filter(v=>v.group===t.group&&same(v.cwd,t.cwd))];
        const learned=[...new Set(versions.flatMap(v=>v.learned||[]).filter(x=>topicOk(x)&&!skills.includes(x)))].slice(0,16);
        const topics=[...new Set(skills.map(x=>x.replace(/^harbor-notes-/,"")).filter(topicOk))];
        const members=[...new Set(versions.flatMap(v=>[v.id,...(v.members||[]).filter(valid)]))];
        grouped.set(t.group,{id:t.id,group:t.group,cwd:t.cwd,title,project,skills,learned,topics,members,external:Number.isSafeInteger(t.external)?t.external:0,
            decisions:[...new Set(versions.flatMap(v=>v.decisions||[]).filter(pin))].slice(0,96)});
    }
    return {host,device,profile,rows:[...grouped.values()].sort((a,b)=>a.group.localeCompare(b.group))};
}
class Catalog{
    constructor(office){this.office=office;this.state=new Map();this.next=0;}
    refresh(valid,force=false,passive=false){
        if(this.pending)return this.pending;
        if(!force&&Date.now()<this.next)return Promise.resolve();
        const office=this.office,check=()=>office.guard(valid);
        const hosts=[...office.desk.hosts.values()].filter(h=>h.spec.durable&&h.specialists&&(!passive||h.bridge.connected));
        if(!hosts.length)return Promise.resolve();
        this.pending=Promise.all(hosts.map(async h=>{
            const host=h.spec.id;
            this.state.set(host,"loading");
            try{
                const page=await scan(h,check);
                check();
                const file=path.join(dirOf(office.storage.dir),hash(host)+".json");
                if(hash(load(file,null))!==hash(page))save(file,page);
                this.state.set(host,"ok");
            }catch{this.state.set(host,"offline");}
        })).finally(()=>{this.pending=null;this.next=Date.now()+(passive?5000:30000);});
        return this.pending;
    }
}
module.exports={Catalog,directory,summary,exclude,scan};
