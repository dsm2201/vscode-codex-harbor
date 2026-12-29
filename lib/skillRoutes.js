"use strict";
// Shared by the library, preview and the standalone chat owner. A route is
// metadata, never a path supplied by another machine or a block of instructions.
const fs=require("node:fs"),path=require("node:path");
const nameOk=s=>typeof s==="string"&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)&&s.length<=64;
const unique=a=>[...new Set(a)];
const words=s=>String(s||"").normalize("NFKC").toLowerCase().replace(/ё/g,"е").match(/[\p{L}\d]+/gu)||[];
const compact=s=>words(s).join("");
const stem=w=>w.length>=6?w.replace(/(?:иями|ами|ого|ение|ения|ению|ений|ую|ая|ов|ах|ам|ом|ые|ый|ой|ам|у|е|а|ы|и|я|ю)$/u,""):w;
const common=new Set(words("при для для работы рабочий проект проекта проекты проекте между применяй используй поиск настройки запуск проверка проверяй опыт исходники нужно сделай решение кодекс codex skill skills code project this with from when using debug тесты реализация как что всех").map(stem));
function keys(text){
    return unique(words(text).filter(w=>w.length>=4&&!/^\d+$/.test(w)).map(stem).filter(w=>!common.has(w)));
}
function canonical(s){return path.normalize(s.replace(/^\\\\\?\\(?=[a-z]:\\)/i,"")).toLowerCase();}
function same(a,b){return typeof a==="string"&&typeof b==="string"&&canonical(a)===canonical(b);}
function safeFile(file,limit=262144){
    try{
        const st=fs.lstatSync(file);
        return st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=limit&&same(file,fs.realpathSync.native(file));
    }catch{return false;}
}
function implicit(root,id){
    if(!nameOk(id))return false;
    const policy=path.join(root,id,"agents","openai.yaml");
    try{
        if(!fs.lstatSync(policy,{throwIfNoEntry:false}))return true;
        if(!safeFile(policy,32768))return false;
        const yaml=fs.readFileSync(policy,"utf8");
        // Quoted YAML keys and inline maps can also disable implicit use.
        // Only an explicit true value can grant it when the key is present.
        const keys=[...yaml.matchAll(/\ballow_implicit_invocation\b["']?\s*:\s*/gi)];
        return keys.length===0||keys.length===1&&
            /^(?:true|"true"|'true')[ \t]*(?:$|[#\r\n,}])/i.test(yaml.slice(keys[0].index+keys[0][0].length));
    }catch{return false;}
}
function catalog(entries,allowed){
    const out=[];
    const aliases=new Map([["devsync",["девсинк"]],["codex-harbor",["харбор","harbor"]],
        ["codex-handoff",["хендофф","handoff"]],["share-codex-skills",["scs","скс"]]]);
    for(const entry of Object.values(entries)){
        if(!allowed.has(entry.id)||entry.id==="project-continuity"||entry.id.startsWith("harbor-notes-"))continue;
        const terms=keys([entry.title,entry.description].join(" ")).slice(0,42);
        const names=unique([entry.id,...(aliases.get(entry.id)||[]),...(entry.sources||[]).map(s=>path.win32.basename(s.path))].map(compact))
            .filter(s=>s.length>=3&&s.length<=48&&!/^(studio|src|extensions|work|main|test|server|tools|app|scripts|home|client)$/.test(s));
        out.push({id:entry.id,terms,names});
    }
    // A nickname shared by two projects must never select either automatically.
    const counts=new Map();
    for(const r of out)for(const n of r.names)counts.set(n,(counts.get(n)||0)+1);
    return out.map(r=>({...r,names:r.names.filter(n=>counts.get(n)===1)}));
}
function message(input){
    const text=input.filter(i=>i?.type==="text"&&typeof i.text==="string").map(i=>i.text).join("\n").trim();
    if(/^(?:\[handoff\b|<send_user_message|<environment_context|<skill>|# AGENTS\.md)/i.test(text))return "";
    return text.slice(0,5000).replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|https?:\/\/\S+|^>.*$/gim," ");
}
function related(rows,text){
    const terms=new Set(keys(text)),names=new Set(),ws=words(text);
    for(let i=0;i<ws.length;i++)for(let n=1;n<=4&&n<=ws.length-i;n++)names.add(ws.slice(i,i+n).join(""));
    const count=new Map(),res=[];
    for(const row of rows)for(const term of row.terms||[])count.set(term,(count.get(term)||0)+1);
    for(const r of rows){
        const id=r?.id;
        if(!nameOk(id))continue;
        const named=(r.names||[]).find(w=>names.has(w));
        const hits=(r.terms||[]).filter(w=>terms.has(w)&&count.get(w)<=4);
        const score=hits.reduce((s,w)=>s+1/count.get(w),0);
        if(named||hits.length>=2&&score>=1.45)
            res.push({id,reason:named?"название в задаче":"совпали темы задачи",score:(named?10:0)+score});
    }
    return res.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
}
function route(map,cwd,input=[],pinned){
    const matches=(map.items||[]).filter(r=>same(r?.cwd,cwd));
    const ids=unique(matches.map(r=>r.id).filter(nameOk));
    const routes=(map.routes||[]).filter(r=>same(r?.cwd,cwd));
    const row=routes.length===1?routes[0]:null;
    const base=Array.isArray(pinned)?pinned:ids.length>1?[]:
        unique([...ids,...(row?.skills||[])]);
    const used=new Set(input.filter(i=>i?.type==="skill").map(i=>i.name));
    const result=[];
    const add=(id,reason)=>{
        if(!nameOk(id)||used.has(id)||map.blocked?.includes(id)||map.installed&&!map.installed.includes(id))return false;
        used.add(id);result.push({id,reason});return true;
    };
    add("project-continuity","общий");
    for(const id of base.slice(0,12))add(id,id.startsWith("harbor-notes-")?"решения проекта":"привязан к папке");
    const text=message(input);
    if(!text)return result;
    const list=Array.isArray(map.catalog)?map.catalog:[];
    for(const m of text.matchAll(/(?:^|[\s,(])\$([a-z0-9-]{1,64})(?![\w-])/g)){
        if(result.length>=16)break;
        if(list.some(x=>x.id===m[1]))add(m[1],"указан в задаче");
    }
    if(map.suggest===false||row?.suggest===false)return result;
    let extras=0;
    if(result.length<16&&/(?:^|[^\p{L}\d])(?:scs|скс|share codex skills|библиотек[аеуы] (?:навыков|скиллов)|как в [\p{L}\d_-]{2,})(?![\p{L}\d])/iu.test(text)&&
       list.some(r=>r.id==="share-codex-skills")&&add("share-codex-skills","поиск опыта в библиотеке"))extras++;
    for(const r of related(list,text)){
        if(result.length>=16)break;
        if(add(r.id,r.reason)&&++extras===2)break;
    }
    return result;
}
module.exports={catalog,route,implicit,nameOk,same,safeFile,compact};
