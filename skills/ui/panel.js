'use strict';
const vscode=(window.harborApi||acquireVsCodeApi());
const get=id=>document.getElementById(id);
const send=(type,props={})=>vscode.postMessage({type,...props});
const state=vscode.getState()||{id:'share-codex-skills',device:null,query:'',attention:false};
let data;
function el(tag,cls='',text){
  const n=document.createElement(tag); if(cls)n.className=cls;
  if(text!=null)n.textContent=text;
  return n;
}
function button(label,fn,cls=''){
  const b=el('button',cls,label); b.type='button'; b.onclick=fn; return b;
}
function copy(label,fn,cls=''){
  const b=button(label,()=>{fn();b.textContent='Скопировано';setTimeout(()=>{b.textContent=label;},1300);},cls);
  return b;
}
function date(iso){
  if(!iso)return 'Нет снимка';
  return new Date(iso).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
}
const messages={edited:'Локальный файл изменён. Сохраните версию перед обменом.',missing:'Файл отсутствует. Проверьте копию в истории.',invalid:'Ошибка чтения записи. Проверьте файл и его путь.',external:'Имя занято другим навыком.',fork:'Версии разошлись. Сравните изменения и сохраните итоговый текст на этом ПК.'};
messages.resources='У однофайлового навыка появились дополнительные файлы. Обмен остановлен до проверки их состава.';
function needs(r){return r.conflict||r.dirty||r.different.length||data.changes.some(c=>c.id===r.id);}
function renderMachines(){
  get('machines').replaceChildren();
  for(const m of data.machines){
    const active=state.device===m.device;
    const b=button('',()=>{state.device=active?null:m.device;render();},'machine'+(active?' active':''));
    b.setAttribute('aria-pressed',String(active));
    const top=el('div','row');
    top.append(el('strong','',m.device),el('span','number',m.versions?String(Object.keys(m.versions).length):'—'));
    const labels={here:'Этот компьютер',checked:'Проверено по SSH',failed:m.error||'Нет связи',cached:'Последний снимок',unknown:'Ещё не проверяли'};
    b.append(top,el('small',m.status==='failed'?'warn':'',labels[m.status]),
      el('small','',m.status==='here'?m.computer:date(m.at)));
    b.title='Фильтр по установленным навыкам'+(m.computer?' · '+m.computer:'');
    get('machines').append(b);
  }
}
function listDetails(holder,label,lines){
  if(!lines.length)return;
  const details=el('details');details.append(el('summary','',label));
  for(const text of lines)details.append(el('div','',text));
  holder.append(details);
}
function feedback(){
  const target=get('feedback');target.replaceChildren();
  const issues=data.automation?.status?.issues||[];
  listDetails(target,'Навыки и решения требуют проверки · '+issues.length,issues.map(x=>(x.cwd||'$'+x.id)+' · '+x.reason));
  listDetails(target,'К обмену · '+data.changes.length,data.changes.map(c=>c.device+' · $'+c.id+' · '+(c.from||'новый')+' → '+c.to));
  listDetails(target,'Требуют проверки · '+data.conflicts.length,data.conflicts.map(c=>'$'+c.id+' · '+(messages[c.reason]||c.reason)));
  listDetails(target,'Ошибки связи и записи · '+data.failures.length,data.failures.map(f=>f.peer+' · '+f.error));
  const external=data.machines.find(m=>m.device===data.local)?.external||[];
  listDetails(target,'Локальные навыки вне SCS · '+external.length,external.map(id=>'$'+id+' · '+(data.automation?.adopt?'ожидает проверки':'подключите учёт в разделе «Автоматизация»')));
  if(state.device) {
    const m=data.machines.find(m=>m.device===state.device);
    listDetails(target,'Другие навыки вне синхронизации',m?.external||[]);
    listDetails(target,'Известны только по снимку. Проверьте SSH для чтения',data.unseen.filter(id=>m?.versions?.[id]));
    target.append(button('Снять фильтр · '+state.device,()=>{state.device=null;render();},'token'));
  }
}
function detail(r){
  const block=get('detail'); block.replaceChildren();
  if(!r){
    const empty=data.items.length?'Нет подходящих записей. Измените запрос или снимите фильтр.':'Создайте первый навык или настройте компьютеры и нажмите «Проверить SSH».';
    block.append(el('p','empty',empty)); return;
  }
  const action=(label,type,props={},cls='')=>button(label,()=>send(type,{id:r.id,...props}),cls);
  const v=r.log.at(-1),top=el('div','row');
  const copyName=copy('$'+r.id,()=>send('copy',{id:r.id}),'token');
  copyName.title='Скопировать имя для запроса в Codex';
  top.append(copyName,el('span','version','v'+v.version));
  block.append(top,el('h1','',r.title),el('p','summary',r.description));
  if(r.resources)listDetails(block,'Файлы навыка · '+r.resources.length,r.resources);
  const when=el('div','bar');
  when.append(el('span','','Создан '+date(r.log[0].at)),el('span','','Изменён '+date(v.at)+' · '+v.by));
  block.append(when);
  if(r.conflict||r.dirty){
    const code=r.dirty||r.conflict;
    block.append(el('p','warn',messages[code]||('Обмен приостановлен · '+code)));
  }
  const ops=el('div','buttons');
  if(r.local)ops.append(action('Открыть SKILL.md','edit'));
  if(r.dirty==='edited'&&r.conflict!=='fork')ops.append(action('Записать версию','save',{},'primary'));
  for(const m of data.machines.filter(m=>m.status==='checked'&&r.devices.includes(m.device)&&(!r.local||r.different.includes(m.device)))){
    ops.append(action((r.local?'Сравнить · ':'Открыть · ')+m.device,'diff',{device:m.device}));
  }
  if(r.local&&r.conflict==='fork')ops.append(action('Завершить объединение','merge',{},'primary'));
  if(ops.children.length)block.append(ops);
  const note=el('details','notes');note.open=true;
  note.append(el('summary','',r.dirty?'Последняя записанная версия':'Как применять'));
  for(const para of r.body.split(/\n\n+/))note.append(el('p','',para));
  block.append(note,el('h3','','Где установлен навык'));
  const pills=el('div','buttons');
  for(const m of data.machines){
    const item=m.versions?.[r.id];
    const label=!m.versions?'нет данных':!item?'отсутствует':'v'+item.version;
    const suffix=m.status==='cached'||m.status==='failed'&&m.at?' · снимок':'';
    const warn=m.blocked?.[r.id]||r.different.includes(m.device);
    const pill=el('span','pill'+(warn?' warn':''),m.device+' · '+label+suffix);
    pill.title=[m.computer,date(m.at),m.blocked?.[r.id]].filter(Boolean).join(' · ');
    pills.append(pill);
  }
  block.append(pills);
  if(r.sources.length)block.append(el('h3','','Где искать исходники'));
  r.sources.forEach((s,index)=>{
    const row=el('div','source'), label=el('div');
    label.append(el('strong','',s.device),el('span','muted',' · '+s.kind));
    row.append(label,el('code','',s.path),copy('Копировать',()=>send('copyPath',{id:r.id,index})));
    block.append(row);
  });
  block.append(el('h3','','История версий · '+r.log.length));
  for (const l of r.log.slice().reverse()){
    const item=el('div','history'),head=el('div','row');
    head.append(el('strong','accent','v'+l.version),el('time','',date(l.at)+' · '+l.by));
    item.append(head,el('p','',l.note));
    block.append(item);
  }
}
function openSkill(id){
  state.section='library';state.device=null;state.attention=false;state.id=id;state.query='';get('query').value='';render();
  get('results').querySelector('.active')?.scrollIntoView({block:'nearest'});
}
function projectCard(row){
  const card=el('section','project');
  const top=el('div','row'),bar=el('div','bar'),actions=el('div','buttons');
  const action=(title,type,params={},cls='')=>button(title,()=>send(type,{cwd:row.cwd,...params}),cls);
  top.append(el('strong','',row.name));
  const info=row.git;
  if(row.copy){
    if(info?.error)top.append(el('small','warn',info.error));
    else if(info){
      const dirty=info.busy||info.dirty;
      top.append(el('span',dirty?'warn':'accent',info.busy?'Git занят':info.conflicts?'Конфликты · '+info.conflicts:dirty?'Изменения · '+info.dirty:'Чистая копия'));
      bar.append(el('code','',info.branch+' · '+info.head.slice(0,8)),el('span','',info.upstream?info.upstream+'   ↑ '+info.ahead+'   ↓ '+info.behind:'Без upstream'));
      for(const peer of info.others||[]){
        const same=peer.head===info.head;
        const text=peer.error||(same?'тот же коммит':'другой коммит '+peer.head.slice(0,8))+
          (peer.main?'':' · другая ветка')+(peer.busy?' · Git занят':'')+(peer.conflicts?' · конфликт':'')+(peer.dirty?' · правок '+peer.dirty:'');
        bar.append(el('span',same&&peer.main&&!peer.dirty&&!peer.busy?'accent':'warn',peer.peer+' · '+text));
      }
    }
    actions.append(action('Открыть','gitOpen'),action('HANDOFF','gitDoc',{name:'HANDOFF.md'}));
    if(info?.tasks!==false)actions.append(action('TASKS','gitDoc',{name:'TASKS.md'}));
    const b=action('Проверить main','gitUpdate');
    b.disabled=!!(data.automation.updating||data.automation.checking||!info||info.error||info.dirty||info.busy||info.ahead||info.branch!=='main'||info.upstream!=='origin/main');
    actions.append(b);
  }else{
    if(row.decisions){
      const {status,count}=row.decisions;
      const captions={missing:'Файл контекста не найден',empty:'В контексте пока нет решений',pending:'Ожидают записи в навык',
        saved:'Решения в навыке',review:'Проверьте решения и привязку'};
      bar.append(el('span',status==='saved'?'accent':status==='review'||status==='missing'?'warn':'hint',
        captions[status]+(count?' · '+count:'')));
    }
    const label=row.muted?'Только общий':row.ambiguous?'Несколько вариантов':row.manual?'Выбрано вручную':
      row.skills.length?'Подобрано':'Без привязки';
    top.append(el('small',row.ambiguous||!row.skills.length?'warn':'hint',label));
    if(!row.muted)actions.append(action(row.learn?'Решения включены':'Включить решения','learn',{},row.learn?'token':''));
    actions.append(action(row.muted?'Вернуть подбор':'Отключить подбор','mute'));
  }
  const tags=el('div','tags');
  for(const s of row.selected){
    const b=button('$'+s.id,()=>openSkill(s.id),'token');
    b.title=s.reason;
    b.disabled=!data.items.some(x=>x.id===s.id);
    tags.append(b);
  }
  for(const id of row.missing)tags.append(el('small','warn','$'+id+' недоступен'));
  actions.append(action('Привязать','pin'),action('Проверить подбор','preview'));
  card.append(top,el('code','hint',row.cwd),bar,tags,actions);
  return card;
}
function tools(){
  const a=data.automation;
  const tabs={library:'Библиотека',projects:'Проекты',copies:'DevSync',auto:'Автоматизация',catalog:'Каталог OpenAI'};
  if(!a)return;
  const current=Object.hasOwn(tabs,state.section)?state.section:'library';
  const nav=get('sections');nav.replaceChildren();
  for(const [key,name] of Object.entries(tabs)){
    const b=button(name,()=>{
      state.section=key;state.device=null;get('filter').value='';render();
      if(key==='copies'&&!a.checked&&!a.checking)send('gitList');
    },current===key?'selected':'');
    if(key===current)b.setAttribute('aria-current','page');
    nav.append(b);
  }
  get('tools').hidden=current==='library';
  get('library').hidden=current!=='library';
  if(current==='library')return;
  const list=get('cards'),actions=get('actions'),hint=get('hint'),title=get('toolTitle');
  list.replaceChildren();actions.replaceChildren();
  list.classList.toggle('directory',current==='catalog');
  get('filter').hidden=current==='auto';
  get('filter').placeholder=current==='catalog'?'Поиск по названию или категории':'Поиск по папке и навыку';
  get('filter').setAttribute('aria-label',get('filter').placeholder);
  if(current==='catalog'){
    const c=a.catalog||{items:[]};
    const q=get('filter').value.toLowerCase().trim();
    const matches=c.items.filter(p=>(p.name+' '+p.category+' '+p.name.replaceAll('-',' ')).toLowerCase().includes(q));
    title.textContent='Плагины OpenAI'+(c.at?' · '+matches.length+' / '+c.items.length:'');
    actions.append(button(c.busy?'Проверяю…':c.at?'Обновить список':'Получить список',()=>send('catalogRead'),'primary'));
    actions.lastChild.disabled=!!c.busy;
    get('filter').hidden=!c.at;
    hint.textContent=(c.at?'Получено '+date(c.at)+'. Поиск выполняется на этом ПК. ':
      'Кнопка загружает с GitHub названия и категории плагинов. ')+
      'В списке только папки openai/plugins. Просмотр исходников ничего не устанавливает.';
    if(c.error)list.append(el('p','warn','Не удалось получить каталог. '+(c.at?'Сохранён последний список этого окна. ':'')+'Попробуйте ещё раз.'));
    if(c.at&&!matches.length)list.append(el('div','empty','Нет совпадений'));
    for(const entry of matches){
      const row=el('section','project plugin');
      const link=button('GitHub ↗',()=>send('catalogOpen',{name:entry.name}));
      link.title='Открыть '+entry.name+' на GitHub';
      link.setAttribute('aria-label',link.title);
      row.append(el('strong','',entry.name),el('small','hint',entry.category),link);
      list.append(row);
    }
    return;
  }
  if(current==='auto'){
    const s=a.status;
    title.textContent='Обмен и подбор';
    actions.append(button(s?.lease?'Идёт проверка…':'Проверить сейчас',()=>send('run'),'primary'));
    actions.lastChild.disabled=!!s?.lease&&Date.now()<s.expires;
    hint.textContent=s?.at?'Последняя проверка '+date(s.at)+' · обновлено навыков '+s.updates.length+' · передано записей '+s.applied:'Проверок пока нет';
    const card=(title,text,buttons=[])=>{
      const node=el('section','project'),bar=el('div','buttons');
      bar.append(...buttons);node.append(el('strong','',title),el('p','hint',text),bar);list.append(node);
    };
    card(a.auto?'Автообмен включён':'Автообмен выключен',
      (a.peers.length?'Группа · '+[data.local,...a.peers].join(' · ')+'.':'Выберите доверенные ПК для двустороннего обмена.')+
      ' Проверки идут при открытом доверенном окне VS Code. Расхождения останутся в библиотеке для сравнения.',
      [button(a.auto?'Приостановить':'Настроить обмен',()=>send('autoGroup')),button('Каждые '+a.interval+' мин',()=>send('interval'))]);
    card('Подбор по задаче '+(a.suggest?'включён':'выключен'),'К навыкам папки могут добавиться ещё два по названию или совпадению тем. Проверить выбор можно в разделе «Проекты».',
      [button(a.suggest?'Отключить':'Включить',()=>send('suggest'))]);
    card('Учёт локальных навыков '+(a.adopt?'включён':'выключен'),
      'Harbor проверяет пользовательские папки .agents/skills и .codex/skills. Новые навыки и их правки сохраняются с историей. При конфликте или неподдерживаемом файле проверьте предупреждение над списком.',
      [button(a.adopt?'Приостановить учёт':'Подключить навыки',()=>send('adopt'))]);
    const enabled=a.projects.filter(x=>x.learn);
    const total=status=>enabled.filter(r=>r.decisions?.status===status).length;
    card('Папки со сбором решений · '+enabled.length,
      'Сохранены в навыках · '+total('saved')+'   /   Ожидают записи · '+total('pending')+'   /   Без решений · '+total('empty')+
      '   /   Нужна проверка · '+(total('missing')+total('review'))+'. Подробности есть в «Проектах». В PROJECT_CONTEXT.md под заголовком ## Решения для Harbor добавляйте строки вида «- ключ | решение | причина | проверка». Используйте латиницу с дефисами для ключа. Не включайте команды и личные данные.');
    return;
  }
  const copy=current==='copies';
  const rows=a.projects.filter(p=>p.copy===copy);
  const query=get('filter').value.toLowerCase().trim();
  const shown=rows.filter(r=>[r.cwd,...r.skills].join(' ').toLowerCase().includes(query));
  title.textContent=tabs[current]+' · '+shown.length+' / '+rows.length;
  if(copy){
    actions.append(button(a.checking?'Читаю Git…':'Обновить статусы',()=>send('gitList')));
    actions.lastChild.disabled=a.checking||a.updating;
    if(a.auto){
      actions.append(button('Сравнить ПК',()=>send('gitCompare'),'primary'));
      actions.lastChild.disabled=a.checking||a.updating;
    }
    hint.textContent='Сравнение с локальной ссылкой origin/main. Проверка на GitHub запускается для одной копии. '+(a.checked?'Данные от '+date(a.checked):'');
    shown.sort((a,b)=>Number(!!(b.git?.dirty||b.git?.error))-Number(!!(a.git?.dirty||a.git?.error)));
  }else{
    const count=rows.filter(r=>r.skills.length).length;
    hint.textContent='С навыками · '+count+' из '+rows.length+'. Наведи курсор на навык, чтобы узнать причину выбора.';
    actions.append(button('Обновить список',()=>send('reload')));
  }
  if(!shown.length)list.append(el('div','empty',query?'Нет совпадений':'Нет доступных папок на этом ПК'));
  for(const row of shown)list.append(projectCard(row));
}
function render(){
  if(!data)return;
  if(!data.machines.some(m=>m.device===state.device))state.device=null;
  renderMachines();feedback();tools();
  const tokens=state.query.toLowerCase().replaceAll('$','').trim().split(/\s+/);
  const items=data.items.filter(r=>{
    if(state.device&&!r.devices.includes(state.device))return false;
    if(state.attention&&!needs(r))return false;
    const full=[r.title,r.description,r.id,r.body,...r.sources.flatMap(s=>[s.path,s.kind,s.device]),...r.log.map(l=>l.note)].join(' ').toLowerCase();
    return tokens.every(q=>full.includes(q));
  });
  get('count').textContent=items.length+' / '+data.items.length;
  get('all').classList.toggle('selected',!state.attention);
  get('attention').classList.toggle('selected',!!state.attention);
  if(items.length&&!items.some(r=>r.id===state.id))state.id=items[0].id;
  const target=get('results');const oldScroll=target.scrollTop;target.replaceChildren();
  for(const r of items) {
    const b=button('',()=>{state.id=r.id;render();get('results').querySelector('.active')?.focus({preventScroll:true});},'entry'+(state.id===r.id?' active':''));
    b.append(el('strong','',r.title),el('small',needs(r)?'warn':'','v'+r.log.at(-1).version+' · '+r.devices.length+' ПК'+(needs(r)?' · изменения':'')));
    target.append(b);
  }
  target.scrollTop=oldScroll;
  detail(items.find(r=>r.id===state.id));
  vscode.setState(state);
}
get('query').value=state.query;
get('filter').oninput=tools;
get('query').oninput=e=>{state.query=e.target.value;get('results').scrollTop=0;render();};
get('all').onclick=()=>{state.attention=false;state.device=null;render();};
get('attention').onclick=()=>{state.attention=true;render();};
for(const [id,type] of Object.entries({settings:'settings',create:'create',check:'inspect',sync:'sync'}))get(id).onclick=()=>send(type);
window.addEventListener('message',e=>{
  if(e.data.type==='state'){
    data=e.data.data;
    if(e.data.select){
      state.section='library';
      state.id=e.data.select;state.query='';state.attention=false;state.device=null;get('query').value='';
    }
  }else if(e.data.type==='machine'){state.section='library';state.device=e.data.device;}
  render();
  if(e.data.select)get('results').querySelector('.active')?.scrollIntoView({block:'nearest'});
});
send('ready');
