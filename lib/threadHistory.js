"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {createHash}=require("node:crypto");
const {save,load}=require("./model");
const hash=s=>createHash("sha256").update(s).digest("hex");
const valid=id=>typeof id==="string"&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);

function journalDir(local,home){
    return local&&path.join(local,"CodexHandoff","Journals",hash(String(home||os.homedir()).toLowerCase()).slice(0,20));
}
// A title or a shared project does not establish a handoff. Require both
// journals to agree, including a previous successor when the source resumed.
function families(dir,threads){
    const memo=new Map(),result=Object.create(null),ledgers=new Map();
    const read=id=>{
        if(!dir||!valid(id))return;
        if(!memo.has(id)){
            let state;
            try{
                const file=path.join(dir,id,"state.json");
                if(fs.statSync(file).size<=512*1024){
                    const d=JSON.parse(fs.readFileSync(file,"utf8"));
                    if(d.key===id)state={previous:d.previous,next:d.next,last:d.lastCompleted};
                }
            }catch{}
            memo.set(id,state);
        }
        return memo.get(id);
    };
    for(const thread of threads){
        const id=thread?.id;
        let key=id,current=read(id);
        if(!current)continue;
        const seen=new Set([id]);
        while(valid(current.previous)){
            const parent=read(current.previous);
            if(!parent)break;
            // A second return to the same source replaces lastCompleted.
            // Its earlier exclusive claim is still named after that successor.
            if(parent.next!==key&&parent.last!==key&&
                !fs.existsSync(path.join(dir,current.previous,"transfer-"+key+".json")))break;
            key=current.previous;
            if(seen.has(key)||seen.size>=128){key=null;break;}
            seen.add(key);current=parent;
        }
        if(!key)continue;
        const group=hash(key);
        if(!ledgers.has(group))ledgers.set(group,ledger(dir,group));
        const log=ledgers.get(group),retired=log?.retired?.[id];
        result[id]={group,depth:seen.size-1,linked:seen.size>1||valid(current.next)||valid(current.last),
            current:log?.active===id,leftAt:retired?.at,original:retired?.title};
    }
    return result;
}
const historyFile=(dir,group)=>path.join(dir,"versions",group+".json");
function ledger(dir,group){
    try{
        const item=load(historyFile(dir,group),null);
        if(valid(item?.active)&&item.retired&&typeof item.retired==="object"&&!Array.isArray(item.retired))return item;
    }catch{}
}
// When explicitly continuing a pre-ledger chat, keep its existing head until
// a real message arrives. Never overwrite a record created by a concurrent turn.
function rememberActive(dir,t){
    if(!dir||!t.prior||!valid(t.currentId)||t.currentId===t.id)return;
    const links=families(dir,[t,{id:t.currentId}]),group=links[t.id]?.group;
    if(!group||group!==t.family?.group||links[t.currentId]?.group!==group)return;
    const file=historyFile(dir,group);
    if(fs.existsSync(file))return;
    fs.mkdirSync(path.dirname(file),{recursive:true});
    try{fs.writeFileSync(file,JSON.stringify({active:t.currentId,retired:{}}),{flag:"wx",mode:0o600});}
    catch(e){if(e.code!=="EEXIST")throw e;}
}
// Independent from the "current version" pointer. Restoring an old chat
// must not erase the dates of its earlier transitions.
function events(dir,id){
    if(!dir||!valid(id))return [];
    try{
        const file=path.join(dir,"events",id+".json");
        if(fs.statSync(file).size>1048576)return [];
        return load(file,[]).filter(e=>Number.isSafeInteger(e?.at)&&e.at>0&&
            ["prior","current","archive","restore"].includes(e.kind)).map(({at,kind})=>({at,kind}));
    }catch{return [];}
}
function note(dir,id,kind,at=Date.now()){
    if(!dir||!valid(id)||!["prior","current","archive","restore"].includes(kind)||!Number.isSafeInteger(at)||at<1)return;
    const list=events(dir,id);
    const previous=list.slice().reverse().find(e=>["archive","restore"].includes(e.kind)===["archive","restore"].includes(kind));
    if(previous?.kind===kind||previous?.at>at)return;
    save(path.join(dir,"events",id+".json"),[...list,{at,kind}].slice(-8192));
}
function timeline(dir,rows){
    const map=Object.create(null);
    for(const t of rows){
        const list=events(dir,t?.id);
        if(list.length)map[t.id]=list;
    }
    return map;
}
// Only confirmed transfers and real user turns can change the active version.
// Rendering the list and previewing messages are read-only.
function activateVersion(dir,id,{source,title,at=Date.now()}={}){
    if(!valid(id)||!dir||!Number.isSafeInteger(at)||at<1)return;
    const links=families(dir,[{id},{id:source}]),entry=links[id];
    if(!entry?.linked||source&&links[source]?.group!==entry.group)return;
    const old=ledger(dir,entry.group);
    if(old?.active===id||old?.at>at)return;
    const retired=old?.retired||{};
    const retire=key=>{
        if(!valid(key)||key===id)return;
        const name=key===source?title||old?.title:old?.title;
        retired[key]={at,...(name?{title:name}:{})};
    };
    retire(old?.active);retire(source);
    const name=retired[id]?.title;
    delete retired[id];
    save(historyFile(dir,entry.group),{active:id,at,retired,...(name?{title:name}:{})});
    // A timeline failure must never invalidate a committed handoff.
    try{
        for(const key of new Set([old?.active,source]))if(key&&key!==id)note(dir,key,"prior",at);
        note(dir,id,"current",at);
    }catch{/* The version ledger remains authoritative. */}
}
const ms=n=>Number.isFinite(n)&&n>0?(n<1e12?n*1000:n):0;
function organize(items){
    const rows=[...new Map(items.map(t=>[t.host+"/"+t.id,t])).values()].map(t=>({
        ...t,prior:!!t.archived,versions:0,currentId:undefined,leftAt:undefined,lastActive:undefined,original:undefined
    }));
    const activity=t=>ms(t.recencyAt)||ms(t.updatedAt);
    const groups=new Map();
    for(const t of rows){
        if(!/^[a-f\d]{64}$/.test(t.family?.group)||!Number.isInteger(t.family.depth))continue;
        const key=t.host+"/"+t.family.group;
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(t);
    }
    for(const members of groups.values()){
        members.sort((a,b)=>Number(!!a.archived)-Number(!!b.archived)||
            Number(!!b.running)-Number(!!a.running)||Number(!!b.family.current)-Number(!!a.family.current)||activity(b)-activity(a)||
            b.family.depth-a.family.depth||ms(b.updatedAt)-ms(a.updatedAt));
        const head=members[0];
        for(const t of members){
            t.prior=!!t.archived||t!==head&&!t.running;
            if(t.prior){
                t.currentId=head.id;
                t.leftAt=ms(t.family.leftAt)||undefined;
                t.lastActive=activity(t);
                t.original=t.family.original||t.title;
            }
        }
        head.versions=members.filter(t=>t.prior).length;
    }
    return rows.sort((a,b)=>ms(b.updatedAt)-ms(a.updatedAt));
}
// Only a confirmed member of this family can be offered as a continuation.
function successor(dir,id){
    if(!valid(id))return;
    const link=families(dir,[{id}])[id];
    if(!link?.linked||link.current)return;
    const next=ledger(dir,link.group)?.active;
    if(next&&next!==id&&families(dir,[{id:next}])[next]?.group===link.group)return next;
}
module.exports={timeline,note,successor,journalDir,families,organize,activateVersion,rememberActive};
