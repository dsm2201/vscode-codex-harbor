'use strict';
const {randomUUID}=require('node:crypto');
const {digest,check,revision}=require('./store');
const {settings}=require('./preferences');
const {valid,hex,repository}=require('./catalog');
const {policy,edit,scope,origin,subscriptionState,allowed,prepare,install,keyOf}=require('./subscriptions');
const {recommend}=require('./recommend');
const day=86400000,retry=1800000;
const details='https://github.com/openai/plugins/tree/';
function cached(store){
  try{
    const c=store.local('catalog-cache');
    if(c&&hex(c.sha)&&Array.isArray(c.items)&&Array.isArray(c.skills)&&c.items.every(p=>valid(p.name))&&
      c.skills.every(r=>valid(r.plugin)&&valid(r.id)&&hex(r.tree)))return c;
  }catch{}
  return {skills:[],items:[]};
}
function rowsFor(store,map,index,issues=[]){
  const cfg=policy(store).value;
  const hints=index.skills.length&&settings(store).suggest?recommend(map,index.skills):new Map();
  const snap=store.snapshot(),rows=[];
  const followed=new Map(cfg.following.map(l=>[l.id,l]));
  const names=new Set();
  for(const entry of index.skills){
    const {plugin,id}=entry,key=keyOf(entry),item=snap.entries[id],link=followed.get(id);
    const from=origin(item),mine=link?.plugin===plugin;
    const owner=from?.plugin===plugin?from.by:undefined;
    const taken=!!item||snap.external.includes(id)||!!snap.blocked[id]||!!link;
    const status=mine?link.tree===entry.tree?'installed':'update':owner?'shared':
      taken?'occupied':entry.unsupported?'unsupported':cfg.hidden.includes(key)?'hidden':'available';
    const reason=status==='available'?hints.get(key):undefined;
    const local=mine&&subscriptionState(item,link,entry);
    const issue=mine&&(snap.blocked[id]||local==='blocked')?
      'Локальная версия изменилась':local==='review'?'Получена другая версия. Проверьте файлы и подтвердите подписку':
        mine&&link.scope!==scope(store)?'Изменилась группа обмена':
        status==='update'&&link.auto?issues.find(e=>e.key===key)?.reason:undefined;
    rows.push({...entry,key,status,owner,reason,issue,auto:mine&&link.auto,version:item&&revision(item).version});
    names.add(key);
  }
  for(const l of cfg.following)if(!names.has(keyOf(l)))rows.push({key:keyOf(l),id:l.id,plugin:l.plugin,
    status:'missing',auto:l.auto,issue:'Навык отсутствует в каталоге. Локальная версия сохранена'});
  return rows.sort((a,b)=>(b.reason?.score||0)-(a.reason?.score||0)||a.key.localeCompare(b.key));
}
function feed(vscode,store,options={}){
  const {dirty=()=>false,now=Date.now,service=repository(),notify=()=>{},changed=()=>{},
    map=()=>require('./projectSkills').projectIndex(store),alive=()=>true}=options;
  let busy=false,preview,info,generation=0;
  const trusted=()=>check(alive()&&vscode.workspace.isTrusted,'Откройте доверенное окно');
  function state(projects){
    const c=cached(store),report=store.local('catalog-check')||{};
    const {enabled}=policy(store).value;
    const rows=rowsFor(store,projects,c,report.issues);
    const view=preview&&{token:preview.token,id:preview.item.id,plugin:preview.row.plugin,sha:preview.sha,
      files:preview.item.files,previous:preview.old?.files,description:preview.item.description};
    return {busy,enabled,info,preview:view,items:c.items,at:c.at,sha:c.sha,rows,
      suggestions:rows.filter(r=>r.reason).length,attention:rows.filter(r=>r.issue||r.status==='update').length,
      error:report.error,next:report.next,updated:report.updated||[]};
  }
  function entry(key,c=cached(store)){
    const row=c.skills.find(r=>keyOf(r)===key);
    check(row,'Обновите каталог');
    return row;
  }
  function stillActive(ticket){
    trusted();
    const status=store.local('catalog-check');
    check(status?.lease===ticket&&now()<status.expires,'Проверка завершена в другом окне');
  }
  async function updates(index,report,ticket){
    const cfg=policy(store).value;
    const checked=new Map();
    for(const link of cfg.following){
      if(!cfg.enabled||!link.auto)continue;
      const key=keyOf(link),row=index.skills.find(r=>keyOf(r)===key);
      if(!row||row.tree===link.tree)continue;
      try{
        stillActive(ticket);
        if(!policy(store).value.enabled)break;
        check(!row.unsupported,'Неподдерживаемые файлы');
        const prior=allowed(store,row);
        if(prior.review)continue;
        check(prior.link?.approved===link.approved&&prior.link.auto&&link.scope===scope(store),'Изменились настройки');
        if(!checked.has(link.sha))checked.set(link.sha,await service.follows(link.sha,index.sha));
        check(checked.get(link.sha),'Нужно проверить историю источника');
        stillActive(ticket);
        const active=policy(store).value;
        if(!active.enabled)break;
        const current=active.following.find(r=>r.id===link.id);
        if(!current?.auto||digest(current)!==digest(link)||link.scope!==scope(store))continue;
        const files=await service.download(index.sha,row);
        stillActive(ticket);
        const plan=prepare(store,index.sha,row,files);
        check(digest(plan.link||null)===digest(link)&&plan.stable,'Изменены файлы или правила вызова');
        install(store,plan,{dirty,auto:true,background:true});
        report.updated.push(row.id);
      }catch(e){
        if(e.code==='catalogNetwork'){
          report.next=now()+retry;
          report.issues.push({key,reason:'Сбой загрузки. Версия сохранена, повтор через 30 минут'});
          // Avoid hitting the same unavailable service for every subscription.
          break;
        }
        report.issues.push({key,reason:e.message==='Изменены файлы или правила вызова'?e.message:
          'Автообновление приостановлено. Проверьте версию и файлы'});
      }
    }
  }
  // Shared local lease for all VS Code windows, independent of the SSH cycle.
  async function scan(force=false,refresh=()=>{}){
    if(busy||!alive()||!vscode.workspace.isTrusted||(!force&&preview&&now()-preview.opened<1800000))return;
    const prior=store.local('catalog-check'),at=now(),enabled=policy(store).value.enabled;
    if(!force&&(!enabled||!prior?.lease&&prior?.next>at&&prior.next-at<=day))return;
    if(prior?.lease&&prior.started<=at&&prior.expires>at){
      if(force){info='Проверка уже запущена в другом окне';refresh();}
      return;
    }
    const ticket=randomUUID();
    try{store.writeLocal('catalog-check',{...prior,lease:ticket,started:at,expires:at+600000},prior);}
    catch(e){if(e.code==='EEXIST'||store.local('catalog-check')?.lease)return;throw e;}
    busy=true;info=undefined;preview=undefined;
    const report={next:at+day,issues:[],updated:[],notice:prior?.notice};
    let message;
    try{
      refresh();
      const index={...await service.list(),at:now()};
      stillActive(ticket);
      if(!force)check(policy(store).value.enabled,'Фоновый поиск выключен');
      store.writeLocal('catalog-cache',index);
      if(enabled)await updates(index,report,ticket);
      stillActive(ticket);
      const rows=rowsFor(store,map(),index,report.issues);
      const suggestions=rows.filter(r=>r.reason),attention=rows.filter(r=>r.issue||r.status==='update');
      report.notice=digest([suggestions.map(x=>x.key).sort(),attention.map(x=>[x.key,x.tree,x.issue])]);
      if((!force&&report.notice!==prior?.notice&&(suggestions.length+attention.length))||report.updated.length)
        message='Harbor · рекомендаций '+suggestions.length+' · требуют проверки '+attention.length+' · обновлено '+report.updated.length;
    }catch{
      report.error=true;report.next=now()+retry;
    }finally{
      busy=false;
      const current=store.local('catalog-check');
      if(current?.lease===ticket)store.writeLocal('catalog-check',report,current);
      if(alive()){
        if(report.updated.length)changed();
        refresh();
        if(message)notify(message);
      }
    }
    return report;
  }
  async function handle(msg,refresh){
    trusted();
    if(msg.type==='catalogRead')return scan(true,refresh);
    const c=cached(store);
    if(msg.type==='catalogOpen'){
      const name=msg.name;
      check(hex(c.sha)&&valid(name)&&c.items.some(p=>p.name===name),'Выберите плагин в каталоге');
      const suffix=msg.key?'/skills/'+entry(msg.key,c).id:'';
      if(msg.key)check(entry(msg.key,c).plugin===name,'Выберите источник в каталоге');
      return vscode.env.openExternal(vscode.Uri.parse(details+c.sha+'/plugins/'+name+suffix));
    }
    if(msg.type==='catalogCancel'){generation++;preview=undefined;info=undefined;refresh();return;}
    if(busy)return;
    info=undefined;
    if(msg.type==='catalogToggle'){
      edit(store,p=>{p.enabled=!p.enabled;});
      refresh();
      if(policy(store).value.enabled)return scan(true,refresh);
      return;
    }
    if(msg.type==='catalogRestore'){edit(store,p=>{p.hidden=[];});refresh();return;}
    if(msg.type==='catalogPause'){
      edit(store,p=>{const link=p.following.find(r=>keyOf(r)===msg.key);if(link)link.auto=false;});
      preview=undefined;refresh();return;
    }
    const row=entry(msg.key,c);
    if(msg.type==='catalogHide'){
      edit(store,p=>{if(!p.hidden.includes(msg.key))p.hidden.push(msg.key);});
      refresh();return;
    }
    check(msg.type==='catalogPreview'||msg.type==='catalogApprove','Неизвестная команда');
    busy=true;
    try{
      if(msg.type==='catalogPreview'){
        preview=undefined;refresh();
        const previous=allowed(store,row),opened=generation;
        const files=await service.download(c.sha,row);
        trusted();
        if(opened!==generation)return;
        const plan=prepare(store,c.sha,row,files);
        check(digest(previous.old)===digest(plan.old)&&entry(msg.key).tree===row.tree,'Версия изменилась');
        preview={...plan,token:randomUUID(),opened:now()};
        return;
      }
      const plan=preview;
      check(plan&&plan.token===msg.token&&keyOf(plan.row)===msg.key&&plan.row.tree===row.tree,
        'Откройте просмотр выбранной версии');
      const cfg=settings(store),auto='Одобрить и автообновлять',once='Только эту версию';
      const enabled=policy(store).value.enabled;
      const target=cfg.auto?'Автообмен с '+cfg.peers.join(', '):'Сохранение на этом ПК. Дальнейший обмен зависит от настроек SCS';
      const resume=enabled?'':' Выбор автообновления возобновит фоновые проверки для всех подписок этого ПК.';
      const choice=await vscode.window.showWarningMessage('Добавить $'+row.id+' в библиотеку Codex?',{
        modal:true,detail:['openai/plugins · '+row.plugin+' · '+plan.sha.slice(0,12)+' · файлов '+plan.item.files.length,
          target+'.','Инструкции могут влиять на ответы и действия Codex. Подключения плагина отдельно не устанавливаются.',
          'При автообновлении последующие правки текста из этой папки будут приняты без запроса. Изменение состава или правил вызова потребует проверки.'+resume].join('\n\n')
      },auto,once);
      if(choice!==auto&&choice!==once)return;
      trusted();
      check(preview===plan&&entry(msg.key).tree===row.tree,'Обновите просмотр');
      const saved=install(store,plan,{dirty,auto:choice===auto,enabled});
      info='$'+row.id+(saved?' · сохранено в библиотеке':' · подписка обновлена')+(cfg.auto?' · включён обмен с группой':'');
      if(saved)changed();
    }finally{
      if(msg.type==='catalogApprove'&&preview?.token===msg.token)preview=undefined;
      busy=false;if(alive())refresh();
    }
  }
  return {state,scan,handle,close:()=>{generation++;preview=undefined;}};
}
module.exports={feed,rowsFor};
