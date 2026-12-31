'use strict';
const vscode=require('vscode');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createStore,slug,alias,revision,evolve,render,digest,check,packages}=require('./lib/store');
const {group,cycle,scanLocal}=require('./lib/automation');
const prefs=require('./lib/preferences');
const {projectIndex,publish}=require('./lib/projectSkills');
const {same}=require('../lib/skillRoutes');
const {view}=require('./lib/view');
const {window,workspace,commands,Uri}=vscode;

function html(web,root) {
  const ui=Uri.joinPath(root,'ui');
  const nonce=crypto.randomBytes(18).toString('base64');
  return fs.readFileSync(path.join(ui.fsPath,'index.html'),'utf8')
    .replaceAll('%CSP%',web.cspSource).replaceAll('%NONCE%',nonce)
    .replaceAll('%STYLE%',web.asWebviewUri(Uri.joinPath(ui,'style.css')).toString())
    .replaceAll('%SCRIPT%',web.asWebviewUri(Uri.joinPath(ui,'panel.js')).toString());
}

function activate(context) {
  const store=createStore();
  const keep=(...objects)=>context.subscriptions.push(...objects);
  const virtual=new Map();
  let panel, recent, data, busy=false, activeId, disposed=false;
  const dirty=file=>workspace.textDocuments.some(d=>d.isDirty&&same(d.uri.fsPath,file));
  let showCatalog=false;
  const control=require('./lib/control').controls(vscode,store,{
    dirty,alive:()=>!disposed,
    changed:()=>{
      recent=undefined;
      updateProjects();
      if(prefs.settings(store).auto)void tick(true).catch(()=>console.warn('Harbor · проверьте обмен навыками'));
    },
    notify:message=>{
      void window.showInformationMessage(message,'Открыть каталог').then(answer=>{
        if(answer&&!disposed&&workspace.isTrusted){showCatalog=true;open();}
      });
    }
  });
  function report(map){
    const cfg=prefs.settings(store),last=store.local('harbor-status');
    const attention=(recent?.conflicts||last?.conflicts||[]).length+(last?.issues?.length||0)+
      (recent?.failures||last?.failures||[]).length;
    const label=map.installed.length+' навыков · '+map.routes.filter(r=>r.copy).length+' DevSync · '+
      (cfg.auto?'обмен каждые '+cfg.interval+' мин':'ручной обмен')+(attention?' · проверить '+attention:'');
    context.harbor.skillsStatus?.(label,attention);
  }
  function updateProjects(){
    try{
      const map=projectIndex(store);
      const items=publish(store,undefined,map);
      report(map);
      return items;
    }catch{
      context.harbor.skillsStatus?.('Проверьте настройки библиотеки',true);
      return [];
    }
  }
  function refresh(id) {
    const map=projectIndex(store);
    publish(store,undefined,map);
    report(map);
    if(!panel)return;
    const automation=control.state(map);
    const previous=automation.status;
    data=view(group(store,false,undefined,dirty).store,recent||{conflicts:previous?.conflicts,failures:previous?.failures});
    data.automation=automation;
    if(panel){
      panel.webview.postMessage({type:'state',data,select:id,catalog:showCatalog});
      showCatalog=false;
    }
  }
  async function tick(force=false){
    if(busy||disposed||!workspace.isTrusted)return;
    busy=true;
    try{
      const cfg=prefs.settings(store);
      if(!force&&!cfg.auto&&!cfg.adopt&&!cfg.review&&!cfg.projects.some(p=>p.learn))return;
      const result=await cycle(store,{force,dirty});
      if(!result||disposed)return;
      recent=result.recent;
      refresh();
      const s=result.status;
      if(result.notify)void window.showWarningMessage('Harbor · требуют проверки навыки или решения ('+
        (s.conflicts.length+s.issues.length)+')','Открыть навыки').then(v=>{if(v&&!disposed)open();});
      else if(force)window.showInformationMessage('Harbor · новых версий '+s.updates.length+' · записей при обмене '+s.applied+
        ' · конфликтов '+s.conflicts.length+' · ошибок '+(s.failures.length+s.issues.length));
    }finally{busy=false;}
  }
  function guard(fn) {
    return async (...args)=>{
      try{return await fn(...args);}
      catch(e){window.showErrorMessage('Harbor · '+e.message);}
    };
  }
  keep(workspace.registerTextDocumentContentProvider('scs-preview',{provideTextDocumentContent:uri=>virtual.get(uri.toString())||''}));
  function open(id,device){
    activeId=typeof id==='string'?id:undefined;
    if(!panel){
      panel=context.harbor.page('skills');
      panel.onDidDispose(()=>{panel=undefined;control.directory.close();});
      panel.webview.onDidReceiveMessage(guard(async msg=>{
        if(msg.type==='ready'){refresh(activeId);if(device)panel.webview.postMessage({type:'machine',device});return;}
        if(msg.type==='inspect')return scan(false);
        if(msg.type==='sync')return scan(true);
        if(msg.type==='settings')return settings();
        if(msg.type==='create')return create();
        if(msg.type==='reload'){refresh();return;}
        if(msg.type==='run')return tick(true);
        if(msg.type?.startsWith('catalog'))return control.handle(msg,()=>refresh());
        if(['review','adopt','autoGroup','interval','suggest','gitList','gitCompare','pin','mute','learn','preview','gitDoc','gitOpen','gitUpdate'].includes(msg.type)){
          if(!msg.type.startsWith('git')&&msg.type!=='preview')check(!busy,'Идёт обмен');
          await control.handle(msg,()=>{
            if(msg.type==='autoGroup')recent=undefined;
            refresh();
          });
          if(['review','adopt','learn','pin'].includes(msg.type))localRefresh();
          return;
        }
        const id=slug(msg.id);
        const r=data.items.find(x=>x.id===id);
        check(r,'Обновите список навыков');
        if(msg.type==='copy')return vscode.env.clipboard.writeText('$'+id);
        if(msg.type==='copyPath'){
          const src=r.sources[msg.index];
          check(src && Number.isInteger(msg.index),'Выберите путь');
          return vscode.env.clipboard.writeText(src.path);
        }
        if(msg.type==='diff')return compare(id,msg.device);
        if(msg.type==='save')return record(id,false);
        if(msg.type==='merge')return record(id,true);
        if(msg.type==='edit'){
          const file=store.skillFile(id);
          check(store.current(id).text!==null,'Локального файла нет');
          await window.showTextDocument(Uri.file(file),{preview:false,viewColumn:vscode.ViewColumn.Beside});
        }
      }));
      panel.webview.html=html(panel.webview,context.extensionUri);
    }else{
      panel.reveal();
      refresh(activeId);
      if(device) panel.webview.postMessage({type:'machine',device});
    }
  }
  function uriFor(device,item) {
    const uri=Uri.from({scheme:'scs-preview',path:'/'+device+'/'+item.id+'.md',query:digest(item)});
    virtual.set(uri.toString(),item.files?packages.preview(item.files):render(item));
    return uri;
  }
  async function compare(id,peer){
    const remote=recent?.snapshots.find(s=>s.device===peer)?.entries[id];
    check(remote,'Сначала проверьте связь с выбранным компьютером');
    const left=uriFor(peer,remote);
    const local=store.current(id);
    if(local.text===null)return window.showTextDocument(left);
    const right=local.files?uriFor(store.config().device,{...local.item,files:local.files}):Uri.file(store.skillFile(id));
    return commands.executeCommand('vscode.diff',left,right,peer+' ↔ '+store.config().device+' · '+id);
  }
  async function settings(){
    check(!busy,'Дождитесь окончания синхронизации');
    const cfg=store.config();
    const configured=store.local('harbor');
    const device=configured?cfg.device:await window.showInputBox({title:'SSH-псевдоним этого компьютера',value:cfg.device,
      prompt:'Так другие устройства называют этот компьютер. Например, work-pc.'});
    if(!device)return;
    const peers=await window.showInputBox({title:'Доверенные компьютеры',value:cfg.peers.join(', '),
      prompt:'SSH-псевдонимы через запятую. Укажите только свои устройства с проверенными ключами.'});
    if(peers===undefined)return;
    const list=peers.split(',').map(p=>p.trim()).filter(Boolean);
    if(configured)check(configured.peers.every(p=>list.includes(p)),'Сначала измените группу обмена');
    store.configure(alias(device.trim()),list);
    recent=undefined; refresh();
  }
  async function create(){
    const folders=(workspace.workspaceFolders||[]).filter(f=>f.uri.scheme==='file');
    const project=await window.showOpenDialog({title:'Исходники проекта',canSelectFolders:true,canSelectFiles:false,canSelectMany:false,defaultUri:folders[0]?.uri});
    if(!project?.length)return;
    const folder=project[0].fsPath;
    const title=await window.showInputBox({title:'Название проекта или задачи',value:path.basename(folder)});
    if(!title)return;
    const id=await window.showInputBox({title:'Имя навыка для Codex',value:title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''),
      validateInput:value=>{try{slug(value);return store.current(value).status==='absent'?null:'Имя занято';}catch{return 'Используйте строчные латинские буквы, цифры и дефис';}}});
    if(!id)return;
    const description=await window.showInputBox({title:'Когда пригодится этот опыт',prompt:'Укажите технологию, задачу и слова для поиска.'});
    if(!description)return;
    const body=await window.showInputBox({title:'Что стоит повторить в другом проекте',prompt:'Опишите решение и проверку. После создания можно дополнить текст в редакторе.'});
    if(!body)return;
    const {device}=store.config();
    const item=evolve({id,title,description,body,sources:[{device,path:folder,kind:'Исходники проекта'}]},device,'Создан навык для проекта');
    store.save(item,null); store.index();recent=undefined;open(id);refresh(id);
  }
  async function record(id,merge){
    check(!busy,'Идёт обмен');
    const local=store.current(id);
    check(local.item,'На этом компьютере нет версии для редактирования');
    const changed=()=>dirty(store.skillFile(id))||local.files?.some(f=>dirty(path.join(path.dirname(store.skillFile(id)),f.name)));
    check(!changed(),'Сначала сохраните файлы в редакторе');
    const others=[];
    if(merge){
      check(recent?.conflicts.some(c=>c.id===id&&c.reason==='fork'),'Сначала проверьте устройства');
      const names=[];
      for(const s of recent.snapshots) {
        const r=s.entries[id];
        if(!r||s.device===store.config().device||digest(r)===digest(local.item))continue;
        others.push(r);names.push(s.device);
      }
      check(others.length,'Нет версий для объединения');
      const answer=await window.showWarningMessage('Использовать локальные файлы как результат объединения?',
        {modal:true,detail:'Проверьте сравнение с '+names.join(', ')+'. После следующей синхронизации локальная версия заменит расходящиеся версии со всеми вложениями. Прежние версии останутся в истории на соответствующих ПК.'},'Использовать локальную версию');
      if(!answer)return;
    }
    const note=await window.showInputBox({title:'Что изменилось в навыке '+id+'?',prompt:'Эта строка появится в журнале на всех устройствах.'});
    if(!note)return;
    const suggestion=evolve({...local.item},store.config().device,note,local.item,others);
    const version=await window.showInputBox({title:'Версия навыка',value:revision(suggestion).version});
    if(!version)return;
    const latest=store.current(id);
    check(!changed()&&local.text===latest.text&&digest(local.files||[])===digest(latest.files||[])&&
      digest(local.item)===digest(latest.item),'Файлы изменились в процессе. Проверьте их заново');
    store.capture(id,note,version,others);store.index();recent=undefined;refresh(id);
  }
  async function scan(write){
    if(busy)return;
    if(!store.config().peers.length){await settings();if(!store.config().peers.length)return;}
    const conn=group(store,false,undefined,dirty);
    busy=true;
    try{
      open();
      await window.withProgress({location:vscode.ProgressLocation.Notification,title:'Harbor · Навыки'},async progress=>{
        progress.report({message:'Проверяю устройства по SSH…'});
        const p=await conn.inspect();
        recent=p; refresh();
        if(!write)return;
        if(!p.rows.length){
          const msg=p.conflicts.length||p.failures.length?'Нет доступных изменений для обмена. Проверьте статусы устройств и конфликты.':'Версии на всех компьютерах совпадают.';
          window.showInformationMessage(msg);
          return;
        }
        const groups=[...p.updates].filter(([,v])=>v.length).map(([name,v])=>name+' · '+v.length+' ('+v.slice(0,5).map(c=>c.item.id).join(', ')+(v.length>5?'…':'')+')');
        const detail=['Передаются тексты навыков, пути, история версий и имена навыков. На новом устройстве сохраняется список псевдонимов группы. Проверьте изменения и всех адресатов.',...groups,
          ...p.failures.map(f=>f.peer+' · '+f.error),'Конфликтов пропущено — '+p.conflicts.length].join('\n');
        const ok=await window.showInformationMessage('Записать изменения на указанные компьютеры?',{modal:true,detail},'Синхронизировать');
        if(!ok)return;
        progress.report({message:'Проверяю и записываю версии…'});
        recent=await conn.commit(p);refresh();
        window.showInformationMessage('Обновлено записей — '+recent.applied.length+'. Ошибок — '+recent.failures.length+'. Конфликтов — '+recent.conflicts.length+'.');
      });
    }finally{busy=false;}
  }
  for(const [suffix,fn] of Object.entries({open,sync:()=>scan(true),create,settings})){
    keep(commands.registerCommand('shareCodexSkills.'+suffix,guard(fn)));
  }

  let delay;
  function localRefresh(){
    clearTimeout(delay);
    delay=setTimeout(()=>{
      if(disposed||!workspace.isTrusted)return;
      if(busy){localRefresh();return;}
      try{
        const {local}=scanLocal(store,undefined,dirty);
        const previous=store.local('harbor-status');
        if(!previous?.lease&&digest(previous?.issues||[])!==digest(local.issues)){
          store.writeLocal('harbor-status',{...previous,issues:local.issues},previous);
          if(local.issues.length)void window.showWarningMessage('Harbor · проверьте предупреждения в «Навыках»');
        }
        refresh();
      }
      catch{console.warn('Harbor · проверьте настройки проектов');}
    },1200);
  }
  keep(workspace.onDidSaveTextDocument(guard(doc=>{
    const file=doc.uri.fsPath;
    if([store.root,store.fallback].some(root=>{
      const rel=path.relative(root,file);
      return rel&&!path.isAbsolute(rel)&&rel.split(path.sep)[0]!=='..';
    })||path.basename(file)==='PROJECT_CONTEXT.md')localRefresh();
  })));
  if(workspace.createFileSystemWatcher&&vscode.RelativePattern){
    const receipts=workspace.createFileSystemWatcher(new vscode.RelativePattern(store.state,'verified-v1/*/*.json'));
    keep(receipts,receipts.onDidCreate(localRefresh),receipts.onDidChange(localRefresh));
    for(const root of [store.root,store.fallback]){
      const files=workspace.createFileSystemWatcher(new vscode.RelativePattern(root,'*/**/*'));
      keep(files,files.onDidCreate(localRefresh),files.onDidChange(localRefresh),files.onDidDelete(localRefresh));
    }
    let timer;
    const schedule=()=>{clearTimeout(timer);timer=setTimeout(updateProjects,600);};
    for(const root of require('./lib/projectSkills').defaultRoots()){
      if(!require('node:fs').existsSync(root))continue;
      const rules=workspace.createFileSystemWatcher(new vscode.RelativePattern(root,'{*,*/*,*/*/*}/{AGENTS,HANDOFF,PROJECT_CONTEXT}.md'));
      keep(rules,rules.onDidCreate(localRefresh),rules.onDidChange(localRefresh),rules.onDidDelete(schedule));
    }
    keep({dispose(){clearTimeout(timer);}});
  }
  keep(commands.registerCommand('shareCodexSkills.projectMap',async()=>{
    const items=updateProjects();
    await window.showQuickPick(items.map(({cwd,id})=>({label:path.basename(cwd),description:'$'+id,detail:cwd})),
      {title:'Проекты и навыки на этом ПК',matchOnDetail:true,matchOnDescription:true});
  }));
  updateProjects();
  const background=()=>tick().catch(()=>console.warn('Harbor · проверьте автоматизацию навыков'));
  const startup=setTimeout(background,12000),period=setInterval(background,60000);
  const catalog=()=>control.directory.scan(false,()=>{if(panel)refresh();})
    .catch(()=>console.warn('Harbor · проверьте каталог навыков'));
  const firstCatalog=setTimeout(catalog,25000),catalogPeriod=setInterval(catalog,300000);
  for(const timer of [startup,period,firstCatalog,catalogPeriod])timer.unref?.();
  keep({dispose(){disposed=true;clearTimeout(delay);clearTimeout(startup);clearInterval(period);
    clearTimeout(firstCatalog);clearInterval(catalogPeriod);control.directory.close();}});
}
module.exports={activate,html};
