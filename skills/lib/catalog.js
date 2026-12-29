'use strict';
// Fixed public source. No token, local path or search query goes on the wire.
const {createHash}=require('node:crypto');
const {check,slug,packages}=require('./store');
const api='https://api.github.com/repos/openai/plugins/';
const raw='https://raw.githubusercontent.com/openai/plugins/';
const manifestPath='.agents/plugins/marketplace.json';
const hex=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
const categories=new Map([
  ['Developer Tools','Разработка'],['Security','Безопасность'],['Productivity','Продуктивность'],
  ['Communication','Общение'],['Education & Research','Обучение и исследования'],
  ['Creativity','Творчество'],['Finance','Финансы'],['Business & Operations','Бизнес'],
  ['Scientific Research','Наука'],['Data & Analytics','Данные и аналитика']
]);
const valid=s=>typeof s==='string'&&s.length<=64&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
function directory(manifest){
  const entries=manifest?.plugins;
  check(manifest?.name==='openai-curated'&&Array.isArray(entries)&&entries.length<=1000,'Неверный формат каталога');
  const items=[],names=new Set();
  for(const entry of entries){
    const name=entry?.name;
    if(!valid(name)||names.has(name)||entry.policy?.installation!=='AVAILABLE'||
       entry.source?.source!=='local'||entry.source.path!=='./plugins/'+name||
       (entry.policy.products!==undefined&&(!Array.isArray(entry.policy.products)||!entry.policy.products.includes('CODEX'))))continue;
    names.add(name);
    items.push({name,category:categories.get(entry.category)||'Другие'});
  }
  check(items.length,'В каталоге нет подходящих записей');
  return items.sort((a,b)=>a.name.localeCompare(b.name,'en'));
}
function unavailable(){
  return Object.assign(Error('Временная ошибка загрузки каталога'),{code:'catalogNetwork'});
}
async function bytes(url,maxBytes,fetcher,signal){
  let reply;
  try{
    reply=await fetcher(url,{method:'GET',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      signal:AbortSignal.any([signal,AbortSignal.timeout(20000)]),headers:{accept:'*/*'}});
  }catch{throw unavailable();}
  if(!reply.ok||!reply.body||Number(reply.headers.get('content-length')||0)>maxBytes){
    await reply.body?.cancel().catch(()=>{});
    if([403,408,429].includes(reply.status)||reply.status>=500)throw unavailable();
    throw Error('Каталог недоступен');
  }
  let bytes=0;
  const chunks=[];
  try{
    for await(const part of reply.body){
      bytes+=part.byteLength;
      if(bytes>maxBytes)break;
      chunks.push(part);
    }
  }catch{throw unavailable();}
  check(bytes<=maxBytes,'Превышен размер каталога');
  return Buffer.concat(chunks);
}
function blob(file,buf){
  const id=createHash('sha1').update('blob '+buf.length+'\0').update(buf).digest('hex');
  check(file.size===buf.length&&file.sha===id,'Файл не совпадает с версией на GitHub');
  const text=buf.toString('utf8');
  check(Buffer.from(text).equals(buf),'Ожидается UTF-8');
  return text;
}
function folderPaths(rows){
  let total=0;
  const seen=new Set(),files=[];
  check(rows.length>0&&rows.length<=100,'Слишком много объектов');
  for(const row of rows){
    const folder=row.type==='tree'&&row.mode==='040000';
    const name=row.path;
    check(hex(row.sha)&&(folder||row.type==='blob'&&row.mode==='100644'),'Ссылка или исполняемый файл');
    packages.allowed(name,folder);
    const norm=name.normalize('NFC').toLowerCase();
    check(!seen.has(norm),'Повтор имени файла');
    seen.add(norm);
    if(folder)continue;
    check(Number.isSafeInteger(row.size)&&row.size>=0,'Неизвестный размер');
    total+=row.size;
    files.push({name,sha:row.sha,size:row.size});
  }
  check(files.length<=64&&total<=192*1024,'Пакет больше лимита');
  const main=files.find(f=>f.name==='SKILL.md');
  check(main&&main.size<=40500,'Нужен SKILL.md допустимого размера');
  return {files:files.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0),total};
}
function indexTree(items,tree){
  const plugins=new Set(items.map(p=>p.name)),dirs=new Map(),groups=new Map();
  for(const row of tree){
    const m=/^plugins\/([^/]+)\/skills\/([^/]+)(?:\/(.+))?$/.exec(row.path);
    if(!m||!plugins.has(m[1])||!valid(m[2]))continue;
    const key=m[1]+'/'+m[2];
    if(!m[3]){
      check(!dirs.has(key)&&row.type==='tree'&&row.mode==='040000'&&hex(row.sha),'Неверный каталог навыка');
      dirs.set(key,row.sha);
    }else{
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({...row,path:m[3]});
    }
  }
  const skills=[];
  for(const [key,rows] of groups){
    if(!rows.some(f=>f.path==='SKILL.md'))continue;
    const [plugin,id]=key.split('/'),tree=dirs.get(key);
    check(hex(tree),'Неполный список папок');
    const row={plugin,id,tree};
    try{
      slug(id);
      check(!id.startsWith('harbor-notes-'),'Служебное имя');
      const {files,total}=folderPaths(rows);
      row.count=files.length;row.size=total;
    }catch{row.unsupported=true;}
    skills.push(row);
  }
  check(skills.length&&skills.length<=3000,'Некорректный список навыков');
  return skills;
}
function repository(fetcher=globalThis.fetch){
  const json=async(suffix,signal,max=8*1024*1024)=>JSON.parse((await bytes(api+suffix,max,fetcher,signal)).toString('utf8'));
  async function tree(sha,signal){
    check(hex(sha),'Нет версии каталога');
    const result=await json('git/trees/'+sha+'?recursive=1',signal);
    check(result.sha===sha&&result.truncated===false&&Array.isArray(result.tree),'GitHub вернул неполный каталог');
    return result.tree;
  }
  async function list(signal=AbortSignal.timeout(50000)){
    const commit=await json('commits/main?per_page=1',signal);
    const sha=commit.sha;
    check(hex(sha),'Проверьте версию GitHub');
    const rows=await tree(commit.commit.tree.sha,signal);
    const manifest=rows.find(f=>f.path===manifestPath&&f.mode==='100644'&&f.type==='blob');
    check(manifest,'Нет файла каталога');
    const data=await bytes(raw+sha+'/'+manifestPath,256*1024,fetcher,signal);
    const items=directory(JSON.parse(blob(manifest,data)));
    return {sha,items,skills:indexTree(items,rows)};
  }
  async function download(sha,row,signal=AbortSignal.timeout(90000)){
    check(valid(row.plugin)&&valid(row.id)&&!row.unsupported&&hex(sha)&&hex(row.tree),'Неизвестный навык');
    const {files,total}=folderPaths(await tree(row.tree,signal));
    check(files.length===row.count&&total===row.size,'Изменился состав навыка');
    const prefix=raw+sha+'/plugins/'+row.plugin+'/skills/'+row.id+'/';
    const result=[];
    for(let i=0;i<files.length;i+=3){
      result.push(...await Promise.all(files.slice(i,i+3).map(async f=>{
        const url=prefix+f.name.split('/').map(encodeURIComponent).join('/');
        return {name:f.name,text:blob(f,await bytes(url,f.size,fetcher,signal))};
      })));
    }
    return result;
  }
  async function follows(base,head,signal=AbortSignal.timeout(25000)){
    check(hex(base)&&hex(head),'Неизвестная версия');
    const cmp=await json('compare/'+base+'...'+head+'?per_page=1',signal);
    return cmp.status==='ahead'&&cmp.base_commit?.sha===base&&cmp.merge_base_commit?.sha===base;
  }
  return {list,download,follows};
}
module.exports={directory,valid,hex,indexTree,repository};
