"use strict";
// Runs on the chat owner. A listing must never resume or subscribe to threads.
const path=require("node:path"),fs=require("node:fs");
const {createHash}=require("node:crypto");
const {load,save}=require("./model");
const {families}=require("./threadHistory");
const {nameOk,route,same,safeFile}=require("./skillRoutes");
const valid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const hash=s=>createHash("sha256").update(s).digest("hex");
// A user may explicitly associate independent chat families across PCs.
// These are references only. Never copy transcripts, privileges, bindings
// or a project's skill list from an unrelated old working directory.
function associations(dir){
    const file=path.join(dir,"specialist-history.json"),index=new Map();
    if(!fs.existsSync(file))return index;
    if(!safeFile(file,262144))throw Error("history");
    const groups=load(file,null)?.families;
    const pin=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
    if(!Array.isArray(groups))throw Error("history");
    for(const g of groups){
        if(!pin(g?.current)||!Array.isArray(g.previous)||!g.previous.every(v=>Array.isArray(v)&&v.length&&v.every(pin)))throw Error("history");
        for(const key of [g.current,...g.previous.flat()]){
            if(index.has(key))throw Error("conflict");
            index.set(key,{previous:key!==g.current,count:g.previous.length});
        }
    }
    return index;
}
function fingerprint(dir,a){
    if(!a?.type||!(a.email||a.accountId||a.id))throw Error("profile");
    return hash(JSON.stringify([dir,a.type,a.email||"",a.accountId||a.id||""]));
}
const name=s=>typeof s==="string"&&s.length<=100&&/^[\p{L}\d +_.,()·—–-]+$/u.test(s)&&
    !/(?:\d[ ().-]*){5}|[a-z0-9_-]{26}|(?:api.?key|password|token|secret|пароль|токен|секрет|bearer|sk-|ghp_|игнорируй|инструкц|ignore|prompt|\.com\b|\.ru\b)/i.test(s)
    ?s.trim().replace(/\s+/g," "):"";
function collectAllowed(map,cwd){
    const rows=(map.routes||[]).filter(r=>same(r.cwd,cwd));
    if(rows.length>1||rows.some(r=>r.copy||r.muted||r.ambiguous||r.missing?.length))return false;
    return rows.length?!!rows[0].learn:map.review===true;
}
const uniq=list=>[...new Set(list)];
const decisionHash=fields=>hash(JSON.stringify(fields.map(x=>x.trim().replace(/\s+/g," "))));
function history(dir,t,group,map){
    const members=[t.id],skills=[],decisions=[];
    const ledger=path.join(dir,"versions",group+".json");
    if(safeFile(ledger,524288)){
        const d=load(ledger,null);
        if(d?.active===t.id){
            const old=Object.keys(d.retired||{}).filter(valid).map(id=>({id}));
            const links=families(dir,old);
            for(const {id} of old)if(links[id]?.group===group)members.push(id);
        }
    }
    if(collectAllowed(map,t.cwd))for(const id of members.slice(0,128)){
        const context=read(dir,id,t.cwd);
        skills.push(...context.skills);
        decisions.push(...context.decisions);
        // Existing continuity journals are read locally. Match only known
        // skill identifiers. Never transmit the goal, task text or summary.
        const state=path.join(dir,id,"state.json");
        if(safeFile(state,524288)){
            const d=load(state,null);
            if(d?.key===id&&same(d.cwd,t.cwd)&&Array.isArray(d.tasks)){
                const text=d.tasks.slice(-4).join(" ").slice(0,2400);
                if(text)skills.push(...route(map,t.cwd,[{type:"text",text}]).map(x=>x.id));
            }
        }
    }
    return {members,skills:uniq(skills).slice(0,24),decisions:uniq(decisions).slice(0,96)};
}
function file(dir,key){return path.join(dir,"specialist-context",hash(key)+".json");}
function read(dir,key,cwd){
    const f=file(dir,key);
    if(safeFile(f,32768)){
        const d=load(f,null);
        if(d?.scope===hash(cwd)&&Array.isArray(d.skills)&&Array.isArray(d.decisions))return d;
    }
    return {scope:hash(cwd),skills:[],decisions:[]};
}
// Keep only catalog names and fingerprints. A shared folder alone cannot
// establish which chat wrote a decision.
class Experience{
    constructor(dir,projects){this.dir=dir;this.projects=projects;this.turns=new Map();}
    event(key,cwd,m){
        if(!this.dir||!this.projects||!valid(key))return;
        const p=m.params||{},turn=p.turn?.id||p.turnId;
        if(m.method==="thread/closed")this.turns.delete(key);
        if(!turn||!cwd)return;
        if(m.method==="turn/started"){
            this.turns.delete(key);
            if(this.turns.size<128)this.turns.set(key,{turn,cwd,skills:[],decisions:[]});
            return;
        }
        const t=this.turns.get(key);
        if(t?.turn!==turn)return;
        const i=p.item;
        if(m.method==="item/completed"&&i?.type==="userMessage"){
            const map=this.projects.projection();
            if(collectAllowed(map,cwd)&&Array.isArray(i.content))
                t.skills.push(...route(map,cwd,i.content).filter(x=>x.reason!=="общий").map(x=>x.id));
        }
        if(m.method==="item/completed"&&i?.type==="fileChange"&&i.status==="completed"){
            for(const change of (i.changes||[]).slice(0,40)){
                if(!same(change.path,path.join(cwd,"PROJECT_CONTEXT.md")))continue;
                for(const line of String(change.diff||"").slice(0,65536).split(/\r?\n/)){
                    const parts=/^\+\s*-\s+[a-z0-9-]{1,48}\s*\|(.+)$/.exec(line)?.[1].split("|");
                    if(parts?.length===3)t.decisions.push(decisionHash(parts));
                }
            }
        }
        if(m.method!=="turn/completed")return;
        this.turns.delete(key);
        if(p.turn.status!=="completed"||t.cwd!==cwd)return;
        const map=this.projects.projection();
        if(!collectAllowed(map,cwd))return;
        if(t.decisions.length&&!map.routes?.some(r=>same(r.cwd,cwd)&&r.learn))t.decisions=[];
        if(!t.skills.length&&!t.decisions.length)return;
        this.record(key,cwd,t.skills,t.decisions);
    }
    record(key,cwd,skills,decisions){
        if(!valid(key)||!cwd||!this.dir)return;
        const d=read(this.dir,key,cwd);
        const dir=path.dirname(file(this.dir,key));
        if(!fs.existsSync(dir))fs.mkdirSync(dir,{recursive:true});
        if(!same(dir,fs.realpathSync.native(dir)))return;
        save(file(this.dir,key),{scope:d.scope,skills:uniq([...skills,...d.skills]).slice(0,16),
            decisions:uniq([...decisions,...d.decisions]).slice(0,64)});
    }
}
async function page(owner,s,p){
    const dir=owner.memory?.dir,epoch=owner.accountEpoch||0;
    function guard(){
        if(!dir||!s.mobile||!s.ready||!owner.clients.has(s)||epoch!==(owner.accountEpoch||0)||
            owner.runtime?.broken||owner.runtime?.switching)throw Error("scope");
    }
    guard();
    if(p.cursor!=null&&(typeof p.cursor!=="string"||p.cursor.length>4096))throw Error("cursor");
    const [{account},list]=await Promise.all([owner.call("account/read",{refreshToken:false}),
        owner.call("thread/list",{limit:45,archived:false,cursor:p.cursor||null,sourceKinds:["vscode","cli","appServer"],modelProviders:[],useStateDbOnly:true})]);
    guard();
    const profile=fingerprint(dir,account);
    if(p.profile&&p.profile!==profile||!Array.isArray(list?.data))throw Error("changed");
    const related=associations(owner.projects?.dir||dir),links=families(dir,list.data),map=owner.projects?.projection()||{},data=[];
    for(const t of list.data){
        if(!valid(t?.id)||t.archived||path.win32.basename(path.win32.dirname(t.path||""))==="archived_sessions"||t.ephemeral||typeof t.cwd!=="string"||!t.cwd||t.source?.subAgent)continue;
        const family=links[t.id];
        if(family?.leftAt&&!family.current)continue;
        const cwd=t.cwd,group=family?.group||hash(t.id);
        const relation=related.get(group)||related.get(hash(t.id));
        if(relation?.previous)continue;
        // With a ledger, an archived or missing head must never promote a former version.
        if(family?.linked&&!family.current&&safeFile(path.join(dir,"versions",group+".json"),524288))continue;
        const routeRow=map.routes?.find(r=>same(r.cwd,cwd));
        const disabled=routeRow&&(routeRow.copy||routeRow.muted||routeRow.ambiguous||routeRow.missing?.length);
        const context=history(dir,t,group,disabled?{}:map);
        const allowed=x=>nameOk(x)&&x!=="project-continuity"&&map.installed?.includes(x)&&!map.blocked?.includes(x);
        const skills=disabled?[]:route(map,cwd).map(x=>x.id).filter(allowed);
        const query=[t.name,t.preview].filter(Boolean).join(" ");
        const learned=uniq([...context.skills,...(collectAllowed(map,cwd)&&query?route(map,cwd,[{type:"text",text:query}]).map(x=>x.id):[])]).filter(allowed);
        const project=name(path.win32.basename(cwd));
        // Never use a whole first message as a generated specialist description.
        const title=name(t.name)||name(t.name?.split(/[,.!?…\r\n]/,1)[0]?.slice(0,80))||project||"Чат";
        data.push({id:t.id,group,cwd,external:relation?.count||0,title,project,skills,learned,decisions:context.decisions,members:context.members,
            updatedAt:t.updatedAt,recencyAt:t.recencyAt,family:family&&{group,current:family.current,depth:family.depth,linked:family.linked}});

    }
    return {profile,data,next:list.nextCursor||null};
}
module.exports={associations,page,Experience,fingerprint,decisionHash};
