'use strict';
// Local projection only. Never publish machine paths in a peer snapshot.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const selection=require('../../lib/skillRoutes');
const {settings}=require('./preferences');
const {contextFile}=require('./knowledge');
const slug=s=>s.toLowerCase().replace(/[-_\s.]/g,'');
const valid=selection.nameOk;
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
function projectIndex(store,roots=defaultRoots()){
  const cfg=settings(store);
  const {device}=store.config(),{entries,blocked}=store.snapshot();
  const folders=new Map(),explicit=new Map();
  const candidates=new Map(),installed=new Set();
  for(const root of [store.root,store.fallback].filter(Boolean))for(const name of usable(root,true)?fs.readdirSync(root):[]){
    const dir=path.join(root,name),file=path.join(dir,'SKILL.md');
    if(!valid(name)||!usable(dir,true)||!selection.safeFile(file)||blocked[name]||!selection.implicit(root,name))continue;
    if(store.fallback&&fs.existsSync(path.join(root===store.root?store.fallback:store.root,name)))continue;
    const id=/^name:\s*["']?([\w-]+)["']?\s*$/m.exec(fs.readFileSync(file,'utf8').slice(0,2000))?.[1];
    if(id===name)installed.add(name);
  }
  function add(cwd,id,priority){
    folders.set(cwd.toLowerCase(),cwd);
    if(!installed.has(id)||id==='project-continuity'||id.startsWith('harbor-notes-'))return;
    if(id==='share-codex-skills'&&slug(path.basename(cwd))!==slug(id))return;
    const key=cwd.toLowerCase(),prev=candidates.get(key);
    if(!prev||priority>prev.priority)candidates.set(key,{cwd,id,priority});
    else if(priority===prev.priority&&prev.id!==id)prev.id=null;
  }
  // A checkout alias must refer to a single skill. Never use a peer path
  // as a local workspace or bind a generic container to one component.
  const aliases=new Map();
  for(const item of Object.values(entries))for(const s of item.sources||[]){
    if(item.id.startsWith('harbor-notes-')||!installed.has(item.id)||!s.path||!path.win32.isAbsolute(s.path)||
       excluded.test(s.path)||/устаревш|ранняя копия|резервн|архив/i.test(s.kind||''))continue;
    const match=/^[a-z]:[\\/](?:work[\\/])?it[\\/]([^\\/]+)$/i.exec(s.path);
    if(!match)continue;
    const key=slug(match[1]);
    if(!aliases.has(key))aliases.set(key,new Set());
    aliases.get(key).add(item.id);
  }
  for(const root of roots){
    if(!usable(root,true)||!selection.same(root,fs.realpathSync.native(root)))continue;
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
      folders.set(cwd.toLowerCase(),cwd);
      const rules=path.join(cwd,'AGENTS.md');
      const text=selection.safeFile(rules)?fs.readFileSync(rules,'utf8'):'';
      // Only a deliberate list can disambiguate more than one project skill.
      const context=contextFile(cwd);
      const header=selection.safeFile(context)?fs.readFileSync(context,'utf8').split('<!-- handoff-project:v1 -->')[1]?.split('<!-- /handoff-project -->')[0]:'';
      const declared=[text.match(/^\s*(?:Harbor skills|Навыки Harbor)\s*[:—]\s*([^\r\n]+)$/im)?.[1],
        header?.match(/^[ \t-]*(?:Навыки? проекта|Project skills?)\s*[:—]\s*([^\r\n]+)$/im)?.[1]].find(Boolean);
      if(declared){
        const ids=[...declared.matchAll(/\$([a-z0-9-]+)\b/g)].map(m=>m[1]).filter(id=>id!=='project-continuity'&&(installed.has(id)||blocked[id]));
        if(ids.length)explicit.set(cwd.toLowerCase(),ids);
      }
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
      if(/^devsync(?:[\\/]|$)/i.test(rel)&&!folders.has(cwd.toLowerCase()))continue;
      if(!item.id.startsWith('harbor-notes-'))add(cwd,item.id,1);
    }
  }
  const items=[],routes=[];
  for(const [key,cwd] of folders){
    const user=cfg.projects.find(p=>selection.same(p.cwd,cwd));
    const copy=path.basename(path.dirname(cwd)).toLowerCase()==='devsync';
    const single=candidates.get(key)?.id;
    // A blocked project skill must not turn a secondary skill (or a new
    // folder hash) into the owner of the project's decisions.
    const held=!copy&&Object.keys(blocked).find(id=>!id.startsWith('harbor-notes-')&&
      (slug(id)===slug(path.basename(cwd))||entries['harbor-notes-'+id]?.sources.some(s=>
        s.device===device&&selection.same(cwd,s.path))));
    const base=user?.muted?[]:user?.skills.length?user.skills:explicit.get(key)||[held||single].filter(Boolean);
    const skills=[...new Set(base.filter(id=>installed.has(id)&&id!=='project-continuity'))].slice(0,10);
    const id=skills[0];
    if(id)items.push({cwd,id});
    if(!user?.muted){
      if(copy&&installed.has('devsync'))skills.push('devsync');
      for(const entry of Object.values(entries)){
        if(!entry.id.startsWith('harbor-notes-')||!installed.has(entry.id))continue;
        if(entry.sources.some(s=>s.device===device&&selection.same(cwd,s.path))||
          skills.some(linked=>entry.id==='harbor-notes-'+linked))skills.push(entry.id);
      }
    }
    routes.push({cwd,skills:[...new Set(skills)],copy,suggest:!user?.muted&&user?.suggest!==false,
      learn:!copy&&!user?.muted&&user?.learn===true,ambiguous:!id&&candidates.get(key)?.id===null,
      missing:base.filter(id=>!installed.has(id)),manual:!!user?.skills.length,muted:!!user?.muted});
  }
  const order=(a,b)=>a.cwd.localeCompare(b.cwd);
  return {version:1,items:items.sort(order),routes:routes.sort(order),catalog:selection.catalog(entries,installed),installed:[...installed].sort(),
    blocked:Object.keys(blocked),suggest:cfg.suggest,review:cfg.review===true};
}
function publish(store,roots,result=projectIndex(store,roots||defaultRoots())){
  const data=JSON.stringify(result,null,2);
  if(Buffer.byteLength(data)>2*1024*1024)throw Error('Локальный индекс превышает 2 МиБ');
  fs.mkdirSync(store.state,{recursive:true});
  if(!usable(store.state,true)||!selection.same(store.state,fs.realpathSync.native(store.state)))throw Error('Проверьте каталог индекса');
  // Keep the full route policy separate from the file regenerated by 2.5.x.
  for(const name of ['project-routes.json','project-map.json']){
    const target=path.join(store.state,name),tmp=target+'.'+crypto.randomUUID();
    if(fs.lstatSync(target,{throwIfNoEntry:false})){
      if(!selection.safeFile(target,2*1024*1024))throw Error('Проверьте локальный индекс');
      if(fs.readFileSync(target,'utf8')===data)continue;
    }
    try{fs.writeFileSync(tmp,data,{flag:'wx',mode:0o600});fs.renameSync(tmp,target);}
    finally{fs.rmSync(tmp,{force:true});}
  }
  return result.items;
}
module.exports={projectIndex,publish,defaultRoots};
