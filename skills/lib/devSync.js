'use strict';
const fs=require('node:fs'),path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {check,digest}=require('./store');
const {safeFile,same}=require('../../lib/skillRoutes');
const exe=process.platform==='win32'?path.join(process.env.ProgramFiles,'Git','cmd','git.exe'):'git';
const oid=/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
function directory(p){
  const st=fs.lstatSync(p,{throwIfNoEntry:false});
  return st?.isDirectory()&&!st.isSymbolicLink()&&same(p,fs.realpathSync.native(p));
}
function verify(cwd){
  check(path.basename(path.dirname(cwd)).toLowerCase()==='devsync'&&directory(cwd)&&directory(path.join(cwd,'.git'))&&
    ['AGENTS.md','HANDOFF.md','.git/config'].every(n=>safeFile(path.join(cwd,n))),'Проверьте папку DevSync');
}
function document(cwd,name){
  verify(cwd);
  check(['AGENTS.md','HANDOFF.md','TASKS.md'].includes(name)&&safeFile(path.join(cwd,name)),'Документ недоступен');
  return path.join(cwd,name);
}
async function git(cwd,args){
  verify(cwd);
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)));
  try{
    const opts=['--no-optional-locks','-c','core.fsmonitor=false','-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),
      '-c','core.untrackedCache=false','-c','submodule.recurse=false','-c','credential.interactive=false','-c','gc.auto=0'];
    const r=await exec(exe,[...opts,...args],{cwd,windowsHide:true,shell:false,timeout:30000,maxBuffer:2*1024*1024,
      env:{...env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'Never',GIT_ALLOW_PROTOCOL:'https'}});
    return r.stdout;
  }catch{throw Error('Git не выполнил операцию. Проверьте копию, подключение и доступ к origin');}
}
function parse(raw){
  const parts=raw.split('\0').filter(Boolean);
  const info={branch:'',head:'',upstream:'',ahead:0,behind:0,dirty:0,conflicts:0};
  for(let i=0;i<parts.length;i++){
    const line=parts[i],match=line.match(/^# branch\.([a-z]+) (.*)$/);
    if(match){
      const [,key,val]=match;
      if(key==='head')info.branch=val;
      if(key==='oid')info.head=val;
      if(key==='upstream')info.upstream=val;
      if(key==='ab'){
        const [a,b]=val.split(' ');
        info.ahead=Number(a);info.behind=Math.abs(Number(b));
      }
    }else if(!line.startsWith('# ')){
      if(line.startsWith('u '))info.conflicts++;
      if(line.startsWith('2 '))i++;
      info.dirty++;
    }
  }
  return info;
}
async function status(cwd){
  const root=(await git(cwd,['rev-parse','--show-toplevel'])).trim();
  check(same(root,cwd),'Папка отличается от корня Git');
  const info=parse(await git(cwd,['status','--porcelain=v2','--branch','-z','--untracked-files=normal','--ignore-submodules=none']));
  info.busy=['index.lock','rebase-merge','rebase-apply','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_LOG','sequencer']
    .some(n=>fs.existsSync(path.join(cwd,'.git',n)));
  info.tasks=safeFile(path.join(cwd,'TASKS.md'));
  return info;
}
async function inventory(rows){
  const queue=rows.filter(r=>r.copy),items=[];
  async function next(){
    while(queue.length){
      const {cwd}=queue.shift();
      try{items.push({cwd,...await status(cwd)});}
      catch(e){items.push({cwd,error:e.message});}
    }
  }
  await Promise.all([next(),next(),next()]);
  return items.sort((a,b)=>a.cwd.localeCompare(b.cwd));
}
async function origin(cwd){
  const url=(await git(cwd,['remote','get-url','--all','origin'])).trim();
  check(/^https:\/\/github\.com\/[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(url),'Поддерживается один HTTPS-адрес GitHub без встроенных данных входа');
  return url;
}
// Compare only repositories with an identical GitHub origin. Do not send
// directory names, URLs, file names, commit messages or project contents.
async function summarize(rows){
  const out=[],queue=[...rows];
  async function next(){
    while(queue.length){
      const {cwd,branch,head,dirty,conflicts,busy}=queue.shift();
      if(!oid.test(head))continue;
      try{
        const key=digest((await origin(cwd)).toLowerCase().replace(/\.git$/,''));
        out.push({key,head,main:branch==='main',dirty,conflicts,busy});
      }catch{}
    }
  }
  await Promise.all([next(),next()]);
  return out;
}
async function snapshot(roots){
  const rows=[];
  for(const root of roots){
    const base=path.join(root,'DevSync');
    if(!directory(base))continue;
    for(const entry of fs.readdirSync(base,{withFileTypes:true})){
      if(!entry.isDirectory()||entry.isSymbolicLink()||entry.name.startsWith('.')||/archive|backup|архив/i.test(entry.name))continue;
      const cwd=path.join(base,entry.name);
      try{verify(cwd);rows.push({cwd,copy:true});}catch{}
      if(rows.length>=96)break;
    }
  }
  return summarize(await inventory(rows));
}
function match(rows,key){
  const candidates=rows.filter(x=>x.key===key);
  if(candidates.length!==1)return {error:candidates.length?'Несколько копий':'Нет совпадения'};
  const {head,main,dirty,conflicts,busy}=candidates[0];
  check(oid.test(head)&&typeof main==='boolean'&&Number.isSafeInteger(dirty)&&dirty>=0&&
    Number.isSafeInteger(conflicts)&&conflicts>=0&&typeof busy==='boolean','Ошибка сверки Git');
  return {head,main,dirty,conflicts,busy};
}
function ready(s){
  check(s.branch==='main'&&s.upstream==='origin/main'&&oid.test(s.head)&&!s.busy&&!s.dirty&&!s.ahead,
    'Для обновления нужна чистая main без локальных коммитов и незавершённых операций');
}
async function preview(cwd,expected){
  const source=await origin(cwd);
  check(source===expected,'Изменён адрес origin');
  ready(await status(cwd));
  await git(cwd,['fetch','--no-tags','--no-recurse-submodules','origin','refs/heads/main:refs/remotes/origin/main']);
  const info=await status(cwd);ready(info);
  const target=(await git(cwd,['rev-parse','--verify','refs/remotes/origin/main'])).trim();
  check(oid.test(target)&&await origin(cwd)===source,'Адрес или версия изменились');
  if(info.head===target)return;
  await git(cwd,['merge-base','--is-ancestor',info.head,target]);
  const files=(await git(cwd,['diff','--no-ext-diff','--no-textconv','--no-renames','--name-only','-z',info.head,target])).split('\0').filter(Boolean);
  check(!files.some(s=>/(?:^|\/)(?:\.env(?:\.|$)|\.gitmodules$|\.gitattributes$|\.vscode\/|profiles?\/|auth\.json$|.*\.(?:pem|pfx|key)$)/i.test(s)),
    'Изменены профили или служебные файлы. Нужна ручная проверка в Git');
  return {source,from:info.head,target,files,count:info.behind};
}
async function advance(cwd,plan){
  const info=await status(cwd);ready(info);
  check(plan&&info.head===plan.from&&oid.test(plan.target)&&await origin(cwd)===plan.source&&
    (await git(cwd,['rev-parse','--verify','refs/remotes/origin/main'])).trim()===plan.target,'Копия изменилась после просмотра');
  await git(cwd,['merge','--ff-only','--no-edit','--no-autostash','--no-overwrite-ignore',plan.target]);
  check((await status(cwd)).head===plan.target,'Проверьте состояние main');
}
module.exports={document,parse,status,inventory,verify,origin,preview,advance,ready,snapshot,match};
