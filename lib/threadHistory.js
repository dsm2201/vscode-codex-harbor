"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {createHash}=require("node:crypto");
const hash=s=>createHash("sha256").update(s).digest("hex");
const valid=id=>typeof id==="string"&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);

function journalDir(local,home){
    return local&&path.join(local,"CodexHandoff","Journals",hash(String(home||os.homedir()).toLowerCase()).slice(0,20));
}
// A title or a shared project does not establish a handoff. Require both
// journals to agree, including a previous successor when the source resumed.
function families(dir,threads){
    const memo=new Map(),result=Object.create(null);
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
        if(key)result[id]={group:hash(key),depth:seen.size-1};
    }
    return result;
}
const ms=n=>Number.isFinite(n)&&n>0?(n<1e12?n*1000:n):0;
function organize(items){
    const rows=[...new Map(items.map(t=>[t.id,t])).values()].map(t=>({...t,prior:false}));
    const activity=t=>ms(t.recencyAt)||ms(t.updatedAt);
    const groups=new Map();
    for(const t of rows){
        if(!/^[a-f\d]{64}$/.test(t.family?.group)||!Number.isInteger(t.family.depth))continue;
        const key=t.host+"/"+t.family.group;
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push(t);
    }
    for(const members of groups.values()){
        members.sort((a,b)=>Number(!!b.running)-Number(!!a.running)||activity(b)-activity(a)||
            b.family.depth-a.family.depth||ms(b.updatedAt)-ms(a.updatedAt));
        for(const t of members.slice(1))if(!t.running)t.prior=true;
    }
    return rows.sort((a,b)=>ms(b.updatedAt)-ms(a.updatedAt));
}
module.exports={journalDir,families,organize};
