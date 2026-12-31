'use strict';
const path=require('node:path');
const {check}=require('./store');
const {settings,edit,pin,intervals}=require('./preferences');
const {projectIndex}=require('./projectSkills');
const {route,same}=require('../../lib/skillRoutes');
const sync=require('./devSync');
const {coverage}=require('./knowledge');

function controls(vscode,store,options){
  const {window,workspace,commands,Uri}=vscode;
  const directory=require('./feed').feed(vscode,store,options);
  let copies=[],checking=false,updating=false,checked;
  function state(map){
    const cfg=settings(store);
    const projects=map.routes.map(r=>({...r,name:path.basename(r.cwd),decisions:coverage(store,r),
      selected:route(map,r.cwd).filter(x=>!map.blocked.includes(x.id)),
      git:copies.find(v=>same(v.cwd,r.cwd))}));
    const {auto,adopt,suggest,peers,interval}=cfg;
    let catalog;
    try{catalog=directory.state(map);}
    catch{catalog={items:[],rows:[],busy:true,damaged:true};}
    return {projects,auto,adopt,suggest,peers,interval,review:cfg.review===true,status:store.local('harbor-status'),checked,checking,updating,catalog};
  }
  async function handle(msg,refresh){
    check(workspace.isTrusted,'Откройте доверенное окно');
    if(msg.type?.startsWith('catalog'))return directory.handle(msg,refresh);
    const cfg=settings(store);
    if(msg.type==='review'){
      if(!cfg.review&&!await window.showInformationMessage('Собирать проверенные решения по итогам задач?',{modal:true,
        detail:'Включает локальный разбор итогов в проектах с «Решениями» и общих чатах Harbor. Краткие записи попадают в отдельные навыки. При автообмене эти записи будут видны подтверждённым участникам группы.'},'Включить'))return;
      edit(store,c=>{c.review=cfg.review!==true;});
    }else if(msg.type==='adopt'){
      if(!cfg.adopt&&!await window.showInformationMessage('Включить учёт локальных навыков?',{modal:true,
        detail:'Будут учтены пользовательские навыки в .agents/skills и .codex/skills вместе с agents/openai.yaml и поддерживаемыми текстовыми справками. Проверяйте содержимое. При синхронизации эти файлы и последующие правки получат другие ПК группы.'},'Включить'))return;
      edit(store,c=>{c.adopt=!cfg.adopt;});
    }else if(msg.type==='autoGroup'){
      if(cfg.auto){
        edit(store,c=>{c.auto=false;});
      }else{
        const items=store.config().peers.map(label=>({label,picked:cfg.peers.includes(label)}));
        check(items.length,'Сначала добавьте SSH-псевдонимы в разделе «Компьютеры»');
        const selected=await window.showQuickPick(items,{canPickMany:true,title:'Обмен всей библиотекой · отметьте только свои компьютеры'});
        if(!selected?.length)return;
        const peers=selected.map(x=>x.label);
        const ok=await window.showWarningMessage('Включить двусторонний обмен всей библиотекой?',{modal:true,
          detail:'Получатели и источники — '+peers.join(', ')+'. Передаются навыки, пути и история версий. Инструкции могут влиять на Codex. Подтвердите эту же группу на каждом ПК. Расхождения останутся для ручного сравнения.'},'Включить');
        if(!ok)return;
        edit(store,c=>{c.auto=true;c.peers=peers;c.scoped=true;});
      }
    }else if(msg.type==='interval'){
      const chosen=await window.showQuickPick(intervals.map(m=>({label:m+' мин',m})),{title:'Период обновления при открытом Harbor'});
      if(!chosen)return;
      edit(store,c=>{c.interval=chosen.m;});
    }else if(msg.type==='suggest'){
      edit(store,c=>{c.suggest=!cfg.suggest;});
    }else if(msg.type==='gitList'||msg.type==='gitCompare'){
      if(checking||updating)return;
      if(msg.type==='gitCompare'&&!await window.showInformationMessage('Сравнить копии DevSync по SSH?',{modal:true,
        detail:cfg.peers.join(', ')+' · сверяются идентификаторы репозиториев и коммитов, ветка main и число правок. Содержимое рабочих файлов остаётся на каждом ПК.'},'Сравнить'))return;
      checking=true;refresh();
      try{
        copies=await sync.inventory(projectIndex(store).routes);
        if(msg.type==='gitCompare')await require('./compare').compare(store,copies);
        checked=new Date().toISOString();
      }
      finally{checking=false;refresh();}
      return;
    }else{
      const map=projectIndex(store);
      const row=map.routes.find(r=>r.cwd===msg.cwd);
      check(row,'Обновите список проектов');
      const {cwd}=row;
      if(msg.type==='pin'){
        const items=map.installed.filter(id=>!['devsync','project-continuity'].includes(id)&&!id.startsWith('harbor-notes-'))
          .map(id=>({label:'$'+id,id,picked:row.skills.includes(id)}));
        const picked=await window.showQuickPick(items,{canPickMany:true,title:'Навыки папки · до 10. Пустой выбор вернёт автоматический подбор',placeHolder:cwd});
        if(!picked)return;
        const ids=picked.map(x=>x.id);
        if(ids.length>1){
          const main=await window.showQuickPick(picked,{title:'Основной навык для проекта'});
          if(!main)return;
          ids.splice(ids.indexOf(main.id),1);ids.unshift(main.id);
        }
        pin(store,cwd,{skills:ids,muted:false});
      }else if(msg.type==='mute'){
        pin(store,cwd,{muted:!row.muted});
      }else if(msg.type==='learn'){
        check(!row.copy&&!row.muted,'Выберите рабочую папку');
        if(!row.learn&&!await window.showInformationMessage('Собирать проверенные решения в отдельный навык?',{modal:true,
          detail:cwd+'\nТолько раздел «Решения для Harbor» в PROJECT_CONTEXT.md. Используйте доверенный источник. При обмене навык и путь получат другие ПК группы.'},'Включить'))return;
        pin(store,cwd,{learn:!row.learn});
      }else if(msg.type==='preview'){
        const text=await window.showInputBox({title:'Проверить подбор без отправки в чат',placeHolder:'Краткая формулировка задачи'});
        if(text===undefined)return;
        const selected=route(map,cwd,[{type:'text',text:text.slice(0,5000)}]).filter(x=>!map.blocked.includes(x.id));
        await window.showInformationMessage('Выбор для '+path.basename(cwd),{modal:true,detail:selected.map(s=>'$'+s.id+' · '+s.reason).join('\n')||'Подходящих навыков нет'});
        return;
      }else{
        check(row.copy,'Выберите копию DevSync');
        sync.verify(cwd);
        if(msg.type==='gitDoc')return window.showTextDocument(Uri.file(sync.document(cwd,msg.name)),{preview:true,viewColumn:vscode.ViewColumn.Beside});
        if(msg.type==='gitOpen')return commands.executeCommand('vscode.openFolder',Uri.file(cwd),{forceNewWindow:true});
        if(msg.type!=='gitUpdate'||updating||checking)return;
        updating=true;refresh();
        const clean=()=>check(!workspace.textDocuments.some(doc=>doc.isDirty&&doc.uri.scheme==='file'&&
          doc.uri.fsPath.toLowerCase().startsWith(cwd.toLowerCase()+path.sep)),'Сначала сохраните открытые файлы');
        try{
          clean();
          const source=await sync.origin(cwd);
          if(!await window.showInformationMessage('Запросить изменения main?',{modal:true,
            detail:cwd+'\n'+source+'\nБудет обновлена ссылка origin/main. Изменение рабочих файлов подтверждается отдельно.'},'Проверить'))return;
          const plan=await sync.preview(cwd,source);
          if(!plan){window.showInformationMessage('Копия актуальна');return;}
          if(!await window.showWarningMessage('Обновить main до '+plan.target.slice(0,10)+'?',{modal:true,
            detail:cwd+'\n'+plan.source+'\nКоммитов '+plan.count+' · файлов '+plan.files.length+'\n'+
              plan.files.slice(0,20).join('\n')+(plan.files.length>20?'\n…':'')},'Обновить'))return;
          clean();
          await sync.advance(cwd,plan);
          window.showInformationMessage('DevSync · main обновлена');
        }finally{
          updating=false;
          copies=copies.filter(c=>c.cwd!==cwd).concat(await sync.inventory([row])); refresh();
        }
        return;
      }
    }
    refresh();
  }
  return {state,handle,directory};
}
module.exports={controls};
