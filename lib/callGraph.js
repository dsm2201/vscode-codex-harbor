"use strict";
// This projection never navigates the vault, runs a command, opens a desktop
// window or asks a model. Only the authenticated call may read its labels.
const fs=require("node:fs");
const {load}=require("./model");
const {hash,caption}=require("./knowledgeSource");
const {KnowledgeIndex}=require("./knowledgeIndex");
const {sameFolder}=require("./deskActivity");

function compact(graph){
    if(!graph?.nodes?.length)return;
    const nodes=[],ids=new Map(),edges=[];
    const home=graph.nodes.find(n=>n.kind==="home");
    for(const n of home?[home,...graph.nodes]:graph.nodes){
        if(!n?.id||!n.title||ids.has(n.id)||nodes.length>=24)continue;
        // Never send stable knowledge IDs, file paths, bodies or scoring metadata.
        const title=caption(n.title);
        if(!title||/https?:|@|[a-z]:[\\/]|^[/\\]/i.test(title))continue;
        const id=String(nodes.length);
        ids.set(n.id,id);
        nodes.push({id,title,kind:n.kind});
    }
    for(const [a,b] of graph.edges||[]){
        if(edges.length>=100)break;
        if(a!==b&&ids.has(a)&&ids.has(b))edges.push([ids.get(a),ids.get(b)]);
    }
    if(nodes.length)return {nodes,edges};
}
function participants(desk,roles){
    const nodes=[{id:"home",title:"Harbor",kind:"home"}],edges=[],hosts=new Set();
    for(const r of roles.slice(0,12)){
        const host=desk.hosts.get(r.host)?.spec;
        if(!host)continue;
        const id="role-"+nodes.length;
        nodes.push({id,title:r.chat?r.title:r.name,kind:"specialist"});
        edges.push(["home",id],[id,"host-"+r.host]);hosts.add(r.host);
    }
    for(const key of hosts)nodes.push({id:"host-"+key,title:desk.hosts.get(key).spec.name,kind:"device"});
    if(!hosts.size){
        const h=[...desk.hosts.values()].find(x=>x.spec.local);
        if(h){nodes.push({id:"local",title:h.spec.name,kind:"device"});edges.push(["home","local"]);}
    }
    return compact({nodes,edges});
}
class CallGraph{
    constructor(office,{direct,knowledge=false,role}={}){
        this.office=office;
        this.direct=direct;
        this.knowledge=knowledge;
        this.role=role;
    }
    // A slow drive or missing vault must never delay a media heartbeat with
    // synchronization. Read the last already-approved local index only.
    project(question,valid,searchGraph){
        try{
            const {office,direct}=this;
            office.guard(valid);
            let roles=office.storage.roles();
            if(direct){
                roles=roles.filter(r=>r.id===direct.threadId&&r.host===direct.host&&sameFolder(r.cwd,direct.cwd));
                if(roles.length!==1)return;
            }else if(this.role){
                roles=roles.filter(r=>r.key===this.role);
                if(roles.length!==1)return;
            }
            const fallback=()=>direct?undefined:participants(office.desk,roles);
            const c=this.knowledge&&office.vault.config();
            if(!c?.enabled)return fallback();
            const topics=direct||this.role?roles[0].topics||[]:undefined;
            if(topics&&!topics.length)return fallback();
            const query=typeof question==="string"?question.trim().slice(-520):"";
            if(!query&&!topics)return fallback();
            const file=office.vault.catalog,stat=fs.statSync(file,{throwIfNoEntry:false});
            if(!stat?.isFile()||stat.size>8*1024*1024)return fallback();
            const selection=hash(c.selected),key=hash([c.id,selection,topics,stat.mtimeMs,stat.size,query]);
            if(searchGraph){
                this.graph=compact(searchGraph);
                this.key=key;
            }else if(key!==this.key){
                const data=load(file,null);
                if(data?.id!==c.id||data.selection!==selection||!Array.isArray(data.rows))return fallback();
                const index=new KnowledgeIndex(data.rows,{sqlite:false});
                const lookup=q=>index.search(q,{limit:6,topics,context:true});
                const result=query?lookup(query):null;
                const view=result?.hits.length?result:topics?lookup(""):null;
                this.graph=compact(view?.graph);
                this.key=key;
            }
            return this.graph||fallback();
        }catch{return undefined;}
    }
}
module.exports={CallGraph,compact,participants};
