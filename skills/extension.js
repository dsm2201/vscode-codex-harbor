'use strict';
const vscode=require('vscode');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {createStore,slug,alias,revision,evolve,render,digest,check}=require('./lib/store');
const {inspect,commit}=require('./lib/mesh');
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
  let panel, recent, data, busy=false, activeId;
  function updateProjects(){
    try{return require('./lib/projectSkills').publish(store);}
    catch{console.warn("ShareCodexSkills: project index unavailable");return [];}
  }
  function refresh(id) {
    updateProjects();
    data=view(store,recent);
    if(panel)panel.webview.postMessage({type:'state',data,select:id});
  }
  function guard(fn) {
    return async (...args)=>{
      try{return await fn(...args);}
      catch(e){window.showErrorMessage('ShareCodexSkills · '+e.message);}
    };
  }
  keep(workspace.registerTextDocumentContentProvider('scs-preview',{provideTextDocumentContent:uri=>virtual.get(uri.toString())||''}));
  function open(id,device){
    activeId=typeof id==='string'?id:undefined;
    if(!panel){
      panel=context.harbor.page('skills');
      panel.onDidDispose(()=>{panel=undefined;});
      panel.webview.onDidReceiveMessage(guard(async msg=>{
        if(msg.type==='ready'){refresh(activeId);if(device)panel.webview.postMessage({type:'machine',device});return;}
        if(msg.type==='inspect')return scan(false);
        if(msg.type==='sync')return scan(true);
        if(msg.type==='settings')return settings();
        if(msg.type==='create')return create();
        if(msg.type==='reload'){refresh();return;}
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
    virtual.set(uri.toString(),render(item));
    return uri;
  }
  async function compare(id,peer){
    const remote=recent?.snapshots.find(s=>s.device===peer)?.entries[id];
    check(remote,'Сначала проверьте связь с выбранным компьютером');
    const left=uriFor(peer,remote);
    if(store.current(id).text===null)return window.showTextDocument(left);
    return commands.executeCommand('vscode.diff',left,Uri.file(store.skillFile(id)),peer+' ↔ '+store.config().device+' · '+id);
  }
  async function settings(){
    check(!busy,'Дождитесь окончания синхронизации');
    const cfg=store.config();
    const device=await window.showInputBox({title:'SSH-псевдоним этого компьютера',value:cfg.device,
      prompt:'Так другие устройства называют этот компьютер. Например, work-pc.'});
    if(!device)return;
    const peers=await window.showInputBox({title:'Доверенные компьютеры',value:cfg.peers.join(', '),
      prompt:'SSH-псевдонимы через запятую. Укажите только свои устройства с проверенными ключами.'});
    if(peers===undefined)return;
    store.configure(alias(device.trim()),peers.split(',').map(p=>p.trim()).filter(Boolean));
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
    const doc=workspace.textDocuments.find(d=>d.uri.fsPath===store.skillFile(id));
    check(!doc?.isDirty,'Сначала сохраните файл в редакторе');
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
      const answer=await window.showWarningMessage('Использовать текущий локальный текст как результат объединения?',
        {modal:true,detail:'Проверьте сравнение с '+names.join(', ')+'. После следующей синхронизации этот текст заменит расходящиеся версии. Прежние версии останутся в истории на соответствующих ПК.'},'Использовать локальный текст');
      if(!answer)return;
    }
    const note=await window.showInputBox({title:'Что изменилось в навыке '+id+'?',prompt:'Эта строка появится в журнале на всех устройствах.'});
    if(!note)return;
    const suggestion=evolve({...local.item},store.config().device,note,local.item,others);
    const version=await window.showInputBox({title:'Версия навыка',value:revision(suggestion).version});
    if(!version)return;
    check(local.text===store.current(id).text,'Файл изменился в процессе. Проверьте его заново');
    store.capture(id,note,version,others);store.index();recent=undefined;refresh(id);
  }
  async function scan(write){
    if(busy)return;
    if(!store.config().peers.length){await settings();if(!store.config().peers.length)return;}
    busy=true;
    try{
      open();
      await window.withProgress({location:vscode.ProgressLocation.Notification,title:'ShareCodexSkills'},async progress=>{
        progress.report({message:'Проверяю устройства по SSH…'});
        const p=await inspect(store);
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
        recent=await commit(store,p);refresh();
        window.showInformationMessage('Обновлено записей — '+recent.applied.length+'. Ошибок — '+recent.failures.length+'. Конфликтов — '+recent.conflicts.length+'.');
      });
    }finally{busy=false;}
  }
  for(const [suffix,fn] of Object.entries({open,sync:()=>scan(true),create,settings})){
    keep(commands.registerCommand('shareCodexSkills.'+suffix,guard(fn)));
  }

  keep(workspace.onDidSaveTextDocument(guard(doc=>{
    if(doc.uri.fsPath.startsWith(store.root+path.sep) && path.basename(doc.uri.fsPath)==='SKILL.md')refresh();
  })));
  if(workspace.createFileSystemWatcher&&vscode.RelativePattern){
    const files=workspace.createFileSystemWatcher(new vscode.RelativePattern(store.root,'*/SKILL.md'));
    let timer;
    const schedule=()=>{clearTimeout(timer);timer=setTimeout(updateProjects,600);};
    for(const root of require('./lib/projectSkills').defaultRoots()){
      if(!require('node:fs').existsSync(root))continue;
      const rules=workspace.createFileSystemWatcher(new vscode.RelativePattern(root,'{*,DevSync/*}/{AGENTS,HANDOFF}.md'));
      keep(rules,rules.onDidCreate(schedule),rules.onDidChange(schedule),rules.onDidDelete(schedule));
    }
    keep(files,files.onDidCreate(schedule),files.onDidChange(schedule),files.onDidDelete(schedule),{dispose(){clearTimeout(timer);}});
  }
  keep(commands.registerCommand('shareCodexSkills.projectMap',async()=>{
    const items=updateProjects();
    await window.showQuickPick(items.map(({cwd,id})=>({label:path.basename(cwd),description:'$'+id,detail:cwd})),
      {title:'Проекты и навыки на этом ПК',matchOnDetail:true,matchOnDescription:true});
  }));
  refresh();
}
module.exports={activate,html};
