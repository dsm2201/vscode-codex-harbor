"use strict";
// One bounded feed per owner profile. Content, tool arguments, user prompts
// and titles never go to disk. The browser resolves titles after authentication.
const path=require("node:path"),{createHash}=require("node:crypto");
const {load,save}=require("./model");
const good=id=>typeof id==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
const kinds=["done","failed","question"];
const week=7*86400000;
class DeskFeed{
    constructor(dir){
        this.rows=[];this.names=new Map();
        if(!dir)return;
        this.file=path.join(dir,"events-v1.json");
        try{
            for(const r of load(this.file,[]).slice(-180))
                if(good(r.id)&&/^[a-f0-9]{32}$/.test(r.key)&&kinds.includes(r.kind)&&
                   Number.isSafeInteger(r.at)&&Math.abs(Date.now()-r.at)<week)
                    this.rows.push({id:r.id,key:r.key,kind:r.kind,at:r.at});
        }catch{}
    }
    name(t){
        if(!good(t?.id)||typeof t.name!=="string"||!t.name.trim())return;
        if(this.names.size>=256)this.names.delete(this.names.keys().next().value);
        this.names.set(t.id,t.name.slice(0,145));
    }
    note(id,kind,turn,question=""){
        if(!good(id)||!kinds.includes(kind)||!turn)return;
        const key=createHash("sha256").update(JSON.stringify([id,kind,turn,question])).digest("hex").slice(0,32);
        if(this.rows.some(r=>r.key===key))return;
        const row={key,id,kind,at:Date.now()};
        this.rows.push(row);
        this.rows=this.rows.filter(r=>row.at-r.at<week).slice(-180);
        if(this.file)try{save(this.file,this.rows);this.unsaved=false;}catch{this.unsaved=true;}
        return row;
    }
    overview(owner){
        const open=new Set(),pending=new Set([...owner.requests.values()].map(q=>q.key));
        for(const c of owner.clients)if(c.ready&&!c.mobile)for(const id of c.chats)if(good(id))open.add(id);
        const tabs=[...open].slice(-128).map(id=>({id,title:this.names.get(id),
            status:pending.has(id)?"question":owner.running(id)?"working":"idle"}));
        const events=this.rows.filter(r=>Date.now()-r.at<week).map(r=>({...r,title:this.names.get(r.id)}));
        return {tabs,events,unsaved:!!this.unsaved};
    }
}
module.exports={DeskFeed};
