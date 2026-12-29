'use strict';
// Local projection only. Never publish machine paths in a peer snapshot.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const slug=s=>s.toLowerCase().replace(/[-_\s.]/g,'');
const valid=s=>/^[a-z0-9][a-z0-9-]{0,62}$/.test(s);
function usable(file,dir=false){
  try{
    const st=fs.lstatSync(file);
    return !st.isSymbolicLink()&&(dir?st.isDirectory():st.isFile()&&st.size<=262144);
  }catch{return false;}
}
function defaultRoots(){
  return ['C:/it','D:/it','E:/Work/it','D:/Work/it','C:/Work/it',path.join(require('node:os').homedir(),'it')].map(p=>path.resolve(p));
}
const excluded=/(?:^|[\\/])(?:LegacyResearch[^\\/]*|tests?|PaintNET-BgremBuild)(?:[\\/]|$)|архив|backup|archive|split-1\.0\.0/i;
function projectIndex(store,roots){
  const {device}=store.config(),{entries,blocked}=store.snapshot();
  const candidates=new Map(),installed=new Set();
  for(const name of usable(store.root,true)?fs.readdirSync(store.root):[]){
    const dir=path.join(store.root,name),file=path.join(dir,'SKILL.md');
    if(!valid(name)||!usable(dir,true)||!usable(file)||blocked[name])continue;
    const id=/^name:\s*["']?([\w-]+)["']?\s*$/m.exec(fs.readFileSync(file,'utf8').slice(0,2000))?.[1];
    if(id===name)installed.add(name);
  }
  function add(cwd,id,priority){
    if(!installed.has(id)||id==='project-continuity')return;
    if(id==='share-codex-skills'&&slug(path.basename(cwd))!==slug(id))return;
    const key=cwd.toLowerCase(),prev=candidates.get(key);
    if(!prev||priority>prev.priority)candidates.set(key,{cwd,id,priority});
    else if(priority===prev.priority&&prev.id!==id)prev.id=null;
  }
  // A checkout alias must refer to a single skill. Never use a peer path
  // as a local workspace or bind a generic container to one component.
  const aliases=new Map();
  for(const item of Object.values(entries))for(const s of item.sources||[]){
    if(!installed.has(item.id)||!s.path||!path.win32.isAbsolute(s.path)||
       excluded.test(s.path)||/устаревш|ранняя копия|резервн|архив/i.test(s.kind||''))continue;
    const match=/^[a-z]:[\\/](?:work[\\/])?it[\\/]([^\\/]+)$/i.exec(s.path);
    if(!match)continue;
    const key=slug(match[1]);
    if(!aliases.has(key))aliases.set(key,new Set());
    aliases.get(key).add(item.id);
  }
  for(const root of roots){
    if(!usable(root,true))continue;
    const children=dir=>fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink()&&!e.name.startsWith('.')&&!excluded.test(e.name));
    const dirs=[];
    for(const e of children(root)){
      const here=path.join(root,e.name);
      if(e.name.toLowerCase()!=='devsync'){dirs.push({cwd:here,entry:e});continue;}
      for(const entry of children(here)){
        const cwd=path.join(here,entry.name);
        if(usable(path.join(cwd,'HANDOFF.md'))&&usable(path.join(cwd,'AGENTS.md')))dirs.push({cwd,entry,copy:true});
      }
    }
    for(const {cwd,entry,copy} of dirs){
      if(!copy&&Object.values(entries).some(i=>i.sources?.some(x=>x.device===device&&
          x.path&&path.resolve(x.path).toLowerCase()===cwd.toLowerCase()&&/ранняя копия|устаревш|резервн/i.test(x.kind||'')))&&
          !usable(path.join(cwd,'AGENTS.md'))&&!usable(path.join(cwd,'PROJECT_CONTEXT.md'))&&
          usable(path.join(cwd,'studio','PROJECT_CONTEXT.md')))continue;
      const alias=copy&&aliases.get(slug(entry.name));
      if(alias?.size===1)add(cwd,[...alias][0],1);
      const rules=path.join(cwd,'AGENTS.md');
      const text=usable(rules)?fs.readFileSync(rules,'utf8'):'';
      for(const id of installed){
        if(slug(id)===slug(entry.name))add(cwd,id,2);
        // Only explicit references to installed skill identifiers count.
        if(new RegExp('(?:\\$|skills[\\\\/]|read_skill\\(["\\x27]|навык\\s+)'+id+'(?![\\w-])','i').test(text))add(cwd,id,3);
      }
    }
    for(const item of Object.values(entries))for(const s of item.sources||[]){
      if(s.device!==device||excluded.test(s.path)||!path.isAbsolute(s.path)||!usable(s.path,true))continue;
      const cwd=path.resolve(s.path),rel=path.relative(root,cwd);
      if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||rel.split(path.sep).length>3||
        /архив|устаревш|ранняя копия|резервн|backup|archive|split-1\.0\.0/i.test(s.kind+' '+rel))continue;
      if(fs.realpathSync(cwd).toLowerCase()!==cwd.toLowerCase())continue;
      add(cwd,item.id,1);
    }
  }
  return {version:1,items:[...candidates.values()].filter(x=>x.id).map(({cwd,id})=>({cwd,id})).sort((a,b)=>a.cwd.localeCompare(b.cwd))};
}
function publish(store,roots){
  const result=projectIndex(store,roots||defaultRoots());
  const target=path.join(store.state,'project-map.json'),tmp=target+'.'+crypto.randomUUID();
  const data=JSON.stringify(result,null,2);
  if(!fs.existsSync(target)||fs.readFileSync(target,'utf8')!==data){
    fs.mkdirSync(store.state,{recursive:true});
    try{fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});fs.renameSync(tmp,target);}
    finally{fs.rmSync(tmp,{force:true});}
  }
  return result.items;
}
module.exports={projectIndex,publish,defaultRoots};
