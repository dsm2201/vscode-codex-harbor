'use strict';
// Subscriptions are local approvals. A peer can send a library record, but
// neither its log nor the catalog cache can authorize background downloads.
const path=require('node:path');
const {digest,check,slug,packages,evolve,revision,ancestor}=require('./store');
const {settings}=require('./preferences');
const {valid,hex}=require('./catalog');
const keyOf=row=>row.plugin+'/'+row.id;
const stamp=item=>item?digest(item):null;
function policy(store){
  const cfg=settings(store),raw=store.local('catalog-policy');
  const {following=[],hidden=[],enabled=cfg.auto&&cfg.adopt}=raw||{};
  check((!raw||raw.version===1)&&typeof enabled==='boolean'&&Array.isArray(hidden)&&Array.isArray(following)&&
    following.length<=200&&new Set(following.map(r=>r.id)).size===following.length&&
    following.every(r=>valid(r.plugin)&&valid(r.id)&&hex(r.tree)&&hex(r.sha)&&typeof r.auto==='boolean'&&
      /^[0-9a-f]{64}$/.test(r.approved)&&(r.content===undefined||/^[0-9a-f]{64}$/.test(r.content))&&
      typeof r.scope==='string'),'Проверьте подписки каталога');
  return {raw,value:{version:1,enabled,following:following.map(r=>({...r})),hidden:[...hidden]}};
}
function edit(store,fn){
  const {raw,value}=policy(store);
  fn(value);
  store.writeLocal('catalog-policy',value,raw);
}
function scope(store){
  const cfg=settings(store);
  return JSON.stringify([cfg.device,cfg.auto,[...cfg.peers].sort()]);
}
function origin(item){
  if(!item?.files)return;
  const entry=revision(item);
  const match=/^OpenAI · ([a-z0-9-]+) · ([a-f0-9]{40}) · ([a-f0-9]{40})$/.exec(entry.note);
  if(match)return {plugin:match[1],tree:match[2],sha:match[3],by:entry.by};
}
function subscriptionState(item,link,row){
  const source=origin(item);
  if(!source||source.plugin!==link.plugin)return 'blocked';
  if(source.tree===link.tree&&stamp(item)===link.approved)return 'approved';
  if(!ancestor(item,link.approved))return 'blocked';
  // A merge changes the history hash. Only locally approved bytes can
  // retain permission. A peer's version label alone is never sufficient.
  if(source.tree===link.tree&&revision(item).parents.length>1&&link.content===digest(item.files))return 'approved';
  return source.tree===row.tree?'review':'blocked';
}
function allowed(store,row){
  const id=slug(row.id);
  check(valid(row.plugin)&&!id.startsWith('harbor-notes-')&&!row.unsupported&&hex(row.tree),'Проверьте источник и состав');
  const old=store.current(id),link=policy(store).value.following.find(r=>r.id===id);
  let review=false;
  if(!link){
    check(old.status==='absent'&&!store.sourceDir(id),'Это имя занято. Местный навык сохранён');
  }else{
    const state=subscriptionState(old.item,link,row);
    check(link.plugin===row.plugin&&old.status==='clean'&&state!=='blocked','Есть другие правки. Сравните их в библиотеке');
    review=state==='review';
  }
  return {old:old.item,link,review};
}
function prepare(store,sha,row,files){
  const {old,link,review}=allowed(store,row);
  const {id,plugin,tree}=row;
  check(hex(sha),'Нет версии источника');
  const meta=packages.validate(id,files);
  check(!review||digest(old.files)===digest(files),'Полученные файлы отличаются от источника');
  const item=evolve({id,...meta,files,sources:[]},settings(store).device,
    'OpenAI · '+plugin+' · '+tree+' · '+sha,old);
  check(!old||old.files.every(f=>files.some(x=>x.name===f.name)),'Выпуск удаляет файлы. Сохранена прежняя версия');
  const layout=old&&digest(old.files.map(f=>f.name))===digest(files.map(f=>f.name));
  const yaml=a=>a.find(f=>f.name==='agents/openai.yaml')?.text;
  return {item,old,link,review,sha,row,scope:scope(store),expected:stamp(old),
    stable:!!layout&&yaml(old.files)===yaml(files)};
}
function pendingEdits(store,item,dirty){
  const base=path.dirname(store.skillFile(item.id));
  return item.files.some(f=>dirty(path.join(base,...f.name.split('/'))));
}
function install(store,plan,{dirty,auto,background=false,enabled=true}){
  const {item,row,sha,link,expected}=plan;
  const current=allowed(store,row);
  const cfg=policy(store).value;
  check(cfg.enabled===enabled&&stamp(current.link)===stamp(link)&&stamp(current.old)===expected&&scope(store)===plan.scope,
    'Настройки или версия изменились. Откройте просмотр заново');
  check(!background||!current.review&&cfg.enabled&&link?.auto&&plan.stable&&link.scope===plan.scope,'Требуется подтверждение');
  check(!pendingEdits(store,item,dirty),'Сначала сохраните открытые файлы навыка');
  check(link||cfg.following.length<200,'Достигнут лимит подписок');
  // A renewed approval of exactly the same tree only changes the local
  // subscription. It must not manufacture a revision for the other PCs.
  const sameTree=link&&(current.review||link.tree===row.tree)&&digest(current.old.files)===digest(item.files);
  // save holds the same per-skill lock as SSH import. A crash or settings
  // conflict between these writes leaves a valid but unapproved new digest.
  if(!sameTree)store.save(item,expected);
  try{
    edit(store,p=>{
      check(p.enabled===enabled&&stamp(p.following.find(x=>x.id===row.id))===stamp(link),'Подписка изменена');
      if(auto&&!background)p.enabled=true;
      p.following=p.following.filter(x=>x.id!==row.id);
      p.following.push({id:row.id,plugin:row.plugin,tree:row.tree,sha,auto,scope:plan.scope,
        approved:sameTree?expected:digest(item),content:digest(item.files)});
      p.hidden=p.hidden.filter(key=>key!==keyOf(row));
    });
  }catch{throw Error('Файлы сохранены. Подписку записать не удалось, автообновление остановлено');}
  if(!sameTree)store.index();
  return !sameTree;
}
module.exports={policy,edit,scope,origin,subscriptionState,allowed,prepare,install,keyOf};
