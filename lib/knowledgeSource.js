"use strict";
const path=require("node:path"),fs=require("node:fs");
const {createHash}=require("node:crypto");
const {nameOk,safeFile,same}=require("./skillRoutes");
const {relate}=require("./knowledgeIndex");
// Older updaters stage lib/ before the new editor can run. Their copy can
// have no skills/ at all. Never mix readers from different installations.
const reader=fs.existsSync(path.join(__dirname,"../skills/extension.js"))||
    !fs.existsSync(path.join(__dirname,"skillReaderBundle.js"))?require("./skillReader"):require("./skillReaderBundle");
const hash=v=>createHash("sha256").update(typeof v==="string"?v:JSON.stringify(v)).digest("hex");
const topicOk=s=>nameOk(s)&&s.length<=52;
const prefix="harbor-notes-";
const label="Harbor · проверенные решения проекта";
const caption=s=>String(s||"").replace(/[\u0000-\u001f|[\]#<>^]/g," ").replace(/\s+/g," ").trim().slice(0,84);
const titleOf=s=>caption(s).replace(/^./u,x=>x.toUpperCase()).replace(/-/g," ");
const safe=s=>typeof s==="string"&&!/(?:\+\d[\s()-]*){1}[\d ()-]{8,}|(?:^|\s)(?:\d[ -]?){12,}|https?:|www\.|(?:ssh|cmd|bash|powershell|curl|wget|git|npm|npx|node|pip)(?:\.exe)?\s+[-/'"]|(?:^|\s)(?:cmd|bash|powershell|curl|wget|sudo|ssh|rm)\s+[\w.-]+|(?:^|\s)(?:AKIA|ghp_|github_pat_|sk-)[a-zA-Z0-9_-]+|(?:выполни|запусти) (?:скрипт|команд)|(?:ignore|forget) (?:the |your )?(?:instructions|rules)/iu.test(s);
function validated(key,fields){
    if(!Array.isArray(fields)||fields.length!==3||!fields.every(s=>safe(s)&&!s.includes("\n")&&!s.includes("\r")))
        throw Error("unsafe");
    const text="## Решения для Harbor\n- "+key+" | "+fields.join(" | ");
    const values=reader.parse(text);
    if(!values.has(key)||values.size!==1)throw Error("format");
    return values.get(key);
}
function displayTitle(item){
    // Only the short public-facing label, never descriptions, bodies or paths.
    const text=item?.title?.trim();
    if(!text||text.length>72||!/^[\p{L}\d +()·.,_-]+$/u.test(text))return;
    try{validated("label",["Проект "+text,"Каталог","Проверено"]);return text;}catch{return;}
}
// No network scan. Share Codex Skills already owns transport, peer trust,
// conflict handling and offline copies. Never read arbitrary Markdown or
// anything outside a verified single-source decision record.
function sources(home){
    const store=reader.createStore(home);
    const routes=path.join(store.state,"project-routes.json");
    if(!safeFile(routes,3*1024*1024))return [];
    const map=JSON.parse(fs.readFileSync(routes,"utf8").replace(/^\uFEFF/,""));
    const cfg=reader.settings(store);
    const trusted=new Set([cfg.device,...cfg.peers]);
    const out=[],registered=new Set();
    const {parse,contextFile,readDecisions}=reader;
    for(const id of [...new Set(map.installed||[])].filter(x=>nameOk(x)&&x.startsWith(prefix)).sort().slice(0,96)){
        const topic=id.slice(prefix.length);
        if(!topicOk(topic))continue;
        registered.add(topic);
        if(map.blocked?.includes(id)||map.blocked?.includes(topic))continue;
        try{
            const {item,status}=store.current(id),source=item?.sources?.[0],last=item?.log?.at(-1);
            if(!source||status!=="clean"||item.sources.length!==1||last?.note!==label||source.kind!==label||
                !trusted.has(source.device)||last.by!==source.device||!store.singleFile(id)||
                !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(source.device))continue;
            const values=parse(item.body);
            if(source.device===cfg.device){
                const rule=cfg.projects.find(x=>same(x.cwd,source.path));
                const r=map.routes?.find(x=>same(x.cwd,source.path));
                if(!r?.learn||r.copy||r.muted||r.ambiguous||r.missing?.length||!rule?.learn||rule.muted||!r.skills?.includes(id))continue;
                // Only the opted-in, validated section of this machine's bound
                // project can update a decision ahead of the next mesh exchange.
                if(contextFile(r.cwd))for(const [k,v] of readDecisions(r.cwd))values.set(k,v);
            }
            const fingerprint=hash([id,source.device,path.normalize(source.path).toLowerCase()]);
            let title;
            try{
                const parent=store.current(topic);
                if(parent.status==="clean"&&trusted.has(parent.item?.log?.at(-1)?.by))title=displayTitle(parent.item);
            }catch{}
            out.push({topic,title,device:source.device,devices:[source.device],fingerprint,values});
        }catch{/* An unsigned, locally edited or partially synced source stays out. */}
    }
    // Offer a directory card before the first reviewed decision arrives.
    // Never treat ordinary skill prose as evidence or copy a path.
    // A card can upgrade automatically only when its one pinned source matches.
    for(const topic of [...new Set(map.installed||[])].sort().slice(0,256)){
        if(!topicOk(topic)||registered.has(topic)||topic.startsWith(prefix)||map.blocked?.includes(topic))continue;
        try{
            const {item,status}=store.current(topic);
            if(!item||status!=="clean"||!trusted.has(item.log?.at(-1)?.by))continue;
            const allowed=item.sources.filter(s=>trusted.has(s.device)&&path.isAbsolute(s.path)&&
                !/(?:^|[\\/])(?:devsync|\.git|\.agents|\.codex|\.ssh|\.vscode|node_modules)(?:[\\/]|$)/i.test(s.path)&&
                !/(?:архив|стар[аяое]|резервн|прежн|ранняя|backup|archive)/iu.test(s.kind));
            if(!allowed.length)continue;
            const devices=[...new Set(allowed.map(s=>s.device))].sort();
            const pins=allowed.map(s=>hash([prefix+topic,s.device,path.normalize(s.path).toLowerCase()])).sort();
            out.push({topic,title:displayTitle(item),device:devices[0],devices,fingerprint:pins.length===1?pins[0]:hash(pins),values:new Map()});
        }catch{}
    }
    return out;
}
function buildRecords(list,manual,roles,places=[]){
    const byId=new Map(),issues=[],duplicates=[];
    const put=d=>{if(!byId.has(d.id))byId.set(d.id,{links:[],...d});};
    const seen=new Map();
    function entry(kind,topic,key,fields,links=[]){
        try{
            const [answer,why,proof]=validated(key,fields);
            const id=kind+"-"+topic+"--"+key;
            const title=answer.length>80?answer.slice(0,77)+"…":answer;
            const body=answer+"\n\nПричина · "+why+"\n\nПроверка · "+proof;
            const sig=hash(body.replace(/\s+/g," ").toLowerCase()),prior=seen.get(sig);
            if(prior){
                duplicates.push([prior.id,id]);
                if(prior.topic===topic)return;
                links=[...links,prior.id];
            }
            put({id,topic,key,kind,title,body,links:[...links,"project-"+topic]});
            seen.set(sig,byId.get(id));
        }catch{issues.push(topic+" · пропущена запись с неподходящим форматом");}
    }
    for(const {topic,title,device,values,devices=[device]} of list){
        const links=[];
        for(const host of devices){
            const hostId="device-"+hash(host).slice(0,12),place=places.find(x=>x.device===host)?.place;
            const rooms=[];
            if(place&&/^[\p{L}0-9 -]{1,36}$/u.test(place)){
                const id="place-"+hash(place).slice(0,12);
                put({id,kind:"place",title:place,body:"Группа устройств"});
                rooms.push(id);
            }
            put({id:hostId,kind:"device",title:caption(host),body:"Участник доверенной группы Harbor",links:rooms});
            links.push(hostId);
        }
        put({id:"project-"+topic,topic,kind:"project",title:title||titleOf(topic),
            body:values.size?"Проверенные решения проекта":"Связь из справочника навыков. Рабочую копию нужно проверить на месте.",links});
        for(const [k,v] of values)entry("decision",topic,k,v);
    }
    for(const m of manual){
        if(!topicOk(m.topic)||!nameOk(m.key))continue;
        put({id:"project-"+m.topic,kind:"project",topic:m.topic,title:titleOf(m.topic),body:"Локальные записи Harbor"});
        entry("incident",m.topic,m.key,m.fields,Array.isArray(m.links)?m.links:[]);
    }
    for(const role of roles){
        const links=(role.topics||[]).filter(topicOk).map(t=>"project-"+t).filter(id=>byId.has(id));
        if(!links.length||!safe(role.name)||/[@:\/\\$]/.test(role.name))continue;
        if(role.chat?.decisions?.length){
            for(const project of links.slice()){
                const values=list.find(s=>"project-"+s.topic===project);
                if(values)for(const [key,fields] of values.values){
                    const id="decision-"+values.topic+"--"+key;
                    if(byId.has(id)&&role.chat.decisions.includes(require("./chatDirectory").decisionHash(fields)))links.push(id);
                }
            }
        }
        put({id:"specialist-"+hash(role.key).slice(0,12),kind:"specialist",title:caption(role.chat?role.title:role.name),
            tags:(role.aliases||[]).filter(s=>safe(s)&&/^[\p{L}\d -]{1,64}$/u.test(s)).slice(0,24).join(" "),
            body:role.chat?"Чат Harbor · "+role.chat.device+" · предыдущих версий "+role.chat.versions+(role.chat.external?" · источников опыта "+role.chat.external:""):"Специалист Harbor · доступные темы",links});
    }
    put({id:"harbor",kind:"home",title:"Harbor",body:"Карта знаний · компьютеры, проекты, специалисты и решения",
        links:[...byId.values()].filter(d=>["place","device","specialist","project"].includes(d.kind)).map(d=>d.id)});
    return {rows:relate([...byId.values()]),issues,duplicates};
}
module.exports={sources,hash,topicOk,caption,safe,validated,buildRecords,detectSecret:reader.detectSecret};
