'use strict';
const fs=require('node:fs'),path=require('node:path');
const {packages,slug,digest,check,evolve,parseEdit,render}=require('./store');
const {settings}=require('./preferences');
const {projectIndex}=require('./projectSkills');

// Discovery is local. No SSH read, peer preview or catalog refresh can enroll
// someone else's files. Only an enabled local cycle or an explicit action can.
function discover(store,{apply=false,dirty=()=>false,roots,map}={}){
  const cfg=settings(store),snap=store.snapshot();
  const issues=[],pending=[],updated=[],unchanged=[],seen=new Set();
  const issue=(id,reason)=>issues.push({id,reason});
  for(const root of [store.root,store.fallback]){
    try{
      if(!fs.existsSync(root))continue;
      packages.location(root,true);
      for(const entry of fs.readdirSync(root,{withFileTypes:true})){
        if(entry.name==='.system'||!entry.isDirectory()&&!entry.isSymbolicLink())continue;
        let id;
        try{id=slug(entry.name);}
        catch{
          issue(entry.name.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/g,'?').slice(0,70),'Проверьте имя папки навыка');
          continue;
        }
        seen.add(id);
      }
    }catch{issue(path.basename(path.dirname(root)),'Проверьте доступ и ссылки в каталоге навыков');}
  }
  for(const id of Object.keys(snap.blocked)){
    if(!seen.has(id))issue(id,snap.blocked[id]==='missing'?'Папка навыка отсутствует. Проверьте копию в истории':'Проверьте запись и доступ к папке навыка');
  }
  for(const id of [...seen].sort()){
    try{
      const prior=snap.entries[id];
      check(snap.blocked[id]!=='invalid','Проверьте запись и состав папки. Возможна ссылка или неподдерживаемый файл');
      const dir=store.sourceDir(id);
      check(dir,'Нет каталога навыка');
      if(prior&&!prior.files){
        check(store.singleFile(id),'Проверьте дополнительные файлы однофайлового навыка перед обменом');
        check(snap.blocked[id]!=='missing','Нет SKILL.md. Проверьте копию в истории');
        // Only learn() can verify a generated file against its owning project.
        if(snap.blocked[id]!=='edited'||id.startsWith('harbor-notes-'))continue;
        const file=store.skillFile(id),{item,status,text}=store.current(id);
        check(!dirty(file),'Сохраните изменения SKILL.md в редакторе');
        check(status==='edited'&&digest(item)===digest(prior),'Версия изменилась во время проверки');
        const fields=parseEdit(prior,text);
        check(fields.sources.length>=prior.sources.length,'Проверьте удалённые пути и запишите версию вручную');
        const next=evolve(fields,cfg.device,'Обновлён локальный SKILL.md',prior);
        check(!text.includes('\ufffd')&&render(next)===text.replace(/\r\n/g,'\n'),
          'Проверьте формат SKILL.md. Автоматическая запись изменила бы текст');
        const hash=digest(text);
        if(!apply)pending.push({id,hash,files:['SKILL.md'],change:true});
        else{
          store.save(next,digest(prior),hash,true);
          updated.push(id);
        }
        continue;
      }
      if(prior&&!snap.blocked[id]){unchanged.push(id);continue;}
      check(!id.startsWith('harbor-notes-')||prior,'Это имя зарезервировано для решений проекта');
      check(fs.existsSync(path.join(dir,'SKILL.md')),'Нет SKILL.md. Проверьте копию');
      let sources=prior?.sources;
      if(!sources){
        map??=projectIndex(store,roots);
        const matches=map.routes.filter(r=>!r.copy&&r.skills[0]===id);
        sources=matches.length===1?[{device:cfg.device,path:matches[0].cwd,kind:'Рабочая папка проекта'}]:[];
      }
      const fields=packages.fields(id,dir,sources);
      check(!fields.files.some(f=>dirty(path.join(dir,f.name))),'Открыты несохранённые файлы');
      check(!prior||prior.files.every(f=>fields.files.some(g=>g.name===f.name)),'Не хватает файлов предыдущей версии');
      evolve(fields,cfg.device,'Проверка',prior);
      const hash=digest(fields.files);
      if(!apply){
        pending.push({id,hash,files:fields.files.map(f=>f.name),change:!!prior});
        continue;
      }
      store.register(id,{hash,sources,expected:prior?digest(prior):null});
      updated.push(id);
    }catch(e){
      issue(id,e instanceof SyntaxError?'Проверьте кавычки и формат описания в SKILL.md':
        e.code?'Папка занята или недоступна':e.message.slice(0,160));
    }
  }
  if(updated.length)store.index();
  return {pending,updated,issues,unchanged};
}
module.exports={discover};
