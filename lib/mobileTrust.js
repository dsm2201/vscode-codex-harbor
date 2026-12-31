"use strict";
const fs=require("node:fs"),path=require("node:path"),net=require("node:net");
const {createHash,randomBytes}=require("node:crypto");

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validKey=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const cookieName="__Host-HarborPhone";
function cookie(value){
    return cookieName+"="+value+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+(value?34560000:0);
}
function credential(header){
    const matches=String(header||"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(cookieName+"="));
    const value=matches.length===1&&matches[0].slice(cookieName.length+1);
    return validKey(value)?value:null;
}

// Scope the pairing to an installation, its local Codex profile and the applied
// set of remote routes. Never persist a profile path, login, IP or bearer token.
function scopeFor(self,origin,specs){
    const local=specs.find(s=>s.local);
    if(!self||!local)return null;
    const ids=specs.map(s=>s.id).sort();
    return ()=>{
        const p=local.profile?.();
        if(local.profile&&!p)return null;
        return digest([self,origin,ids,p?[p.id,p.home,p.email]:"direct"]);
    };
}
class MobileTrust {
    constructor(dir,whois,approve){
        this.dir=dir;
        this.whois=whois;this.approve=approve;
    }
    file(id){
        if(!/^[a-f0-9]{24}$/.test(id))throw Error("Некорректное устройство.");
        return path.join(this.dir,"trusted-"+id+".json");
    }
    list(){
        let files;
        try{files=fs.readdirSync(this.dir);}catch{return [];}
        return files.map(name=>/^trusted-([a-f0-9]{24})\.json$/.exec(name)?.[1])
            .filter(Boolean).map(id=>this.read(id)).filter(Boolean);
    }
    read(id){
        try{
            const r=JSON.parse(fs.readFileSync(this.file(id),"utf8"));
            if(r.version===1&&r.id===id&&validKey(r.scope)&&validKey(r.peer)&&validKey(r.key)&&
               /^[\p{L}\d _-]{1,63}$/u.test(r.name))return r;
        }catch{}
    }
    forget(id){
        try{fs.unlinkSync(this.file(id));}catch(e){if(e.code!=="ENOENT")throw e;}
    }
    async identity({ip,login}){
        if(!net.isIP(ip)||!login)return;
        const {Node:n,UserProfile:u}=await this.whois(ip);
        if(!n?.StableID||!u?.ID||u.LoginName!==login||n.User!==u.ID||
            !n.Addresses?.some(a=>a===ip+(net.isIPv4(ip)?"/32":"/128")))return;
        return {peer:digest([n.StableID,u.ID,login]),
            name:String(n.ComputedName||n.Name||"").split(".")[0].replace(/[^\p{L}\d _-]/gu,"").slice(0,63)};
    }
    async pair(peer,scope,valid){
        if(!scope||this.list().length>=16)return;
        const id=await this.identity(peer);
        if(!id||!valid()||!await this.approve(id.name)||!valid())return;
        const secret=randomBytes(32).toString("hex");
        const record={version:1,id:randomBytes(12).toString("hex"),name:id.name||"Tailscale",scope,peer:id.peer,key:digest(secret)};
        fs.mkdirSync(this.dir,{recursive:true});
        fs.writeFileSync(this.file(record.id),JSON.stringify(record),{flag:"wx",mode:0o600});
        return {record,secret};
    }
    async verify(peer,secret,scope){
        if(!validKey(secret)||!scope)return;
        const key=digest(secret);
        const record=this.list().find(r=>r.scope===scope&&r.key===key);
        if(!record)return;
        const id=await this.identity(peer);
        const fresh=this.read(record.id);
        if(id?.peer===record.peer&&fresh?.key===key&&fresh.scope===scope&&fresh.peer===id.peer)return record;
    }
}
module.exports={MobileTrust,scopeFor,cookie,credential};
