'use strict';
const {digest}=require('./store');

const reasons={
  missing:'Файл отсутствует. Проверьте копию в истории.',
  invalid:'Проверьте доступ к файлу, его формат и путь.',
  resources:'В папке появились дополнительные файлы. Проверьте состав навыка.',
  external:'Имя занято другим навыком. Сравните папки.',
  unsaved:'Сохраните открытый файл в редакторе и повторите синхронизацию.',
  fork:'Версии разошлись. Сравните изменения перед объединением.'
};
function explain(code,id,device){
  if(code==='edited'&&id.startsWith('harbor-notes-support-'))
    return 'Сравните файл решений поддержки с последней записью. Ручные изменения сохранены на этом ПК.';
  if(code==='edited')return id.startsWith('harbor-notes-')?
    'Изменён файл решений. Сравните его с разделом «Решения для Harbor» в PROJECT_CONTEXT.md.':
    'Откройте «Навыки» на '+(device||'этом ПК')+' и нажмите «Синхронизировать». Если учёт выключен, выберите «Записать версию».';
  return reasons[code]||'Проверьте файлы навыка.';
}

// Mesh reports include the origin ("device · edited"), sometimes several.
// One skill can also block learning locally. Present one actionable item.
function problems(status,device,blocked){
  const rows=new Map();
  function add(id,line){
    if(!rows.has(id))rows.set(id,new Set());
    rows.get(id).add(line);
  }
  for(const issue of status?.issues||[]){
    add(issue.id||'',(issue.cwd||device)+' · '+issue.reason);
  }
  // The local editor may already have saved or repaired the file since
  // the last SSH check. Keep remote blockers until a new check confirms them.
  for(const [id,code] of Object.entries(blocked||{})){
    if(!rows.has(id))add(id,device+' · '+explain(code,id,device));
  }
  for(const {id,reason} of status?.conflicts||[]){
    for(const entry of reason.split(', ')){
      const [peer,code]=entry.split(' · ');
      if(!code){add(id,explain(peer,id));continue;}
      if(peer===device&&blocked&&code!=='external')continue;
      add(id,peer+' · '+explain(code,id,peer));
    }
  }
  return [...rows].map(([id,lines])=>({id,text:[...lines].join('\n')}));
}
function summary(rows,failures){
  const [first]=rows;
  if(!first)return failures.length?'Проверьте подключение или запись на '+failures[0].peer+'. Подробности в «Навыках».':
    'Версии на всех проверенных компьютерах совпадают.';
  const rest=rows.length-1+failures.length;
  return (first.id?'$'+first.id+' · ':'')+first.text+(rest?' Ещё '+rest+' в «Навыках».':'');
}
// A manual check must not postpone the scheduled cycle or replace another
// window's lease. Only the result of a completed check supersedes a snapshot.
function reportKey(status){
  return digest([status?.at,status?.synced,status?.checked,status?.issues,status?.conflicts,status?.failures]);
}
function saveCheck(store,prior,inspection,issues){
  const current=store.local('harbor-status');
  if(current?.lease&&current.expires>Date.now()||reportKey(current)!==reportKey(prior))return false;
  const next={...current,checked:Date.now(),conflicts:inspection.conflicts,
    failures:inspection.failures.map(({peer,error})=>({peer,error:error.slice(0,180)}))};
  delete next.lease;delete next.started;delete next.expires;
  if(issues)next.issues=issues;
  try{store.writeLocal('harbor-status',next,current);return true;}
  catch(e){
    if(e.code==='EEXIST'||digest(store.local('harbor-status'))!==digest(current))return false;
    throw e;
  }
}
module.exports={explain,problems,summary,reportKey,saveCheck};
