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
  listDetails(target,'К обмену · '+data.changes.length,data.changes.map(c=>c.device+' · $'+c.id+' · '+(c.from||'новый')+' → '+c.to));
  listDetails(target,'Требуют проверки · '+data.conflicts.length,data.conflicts.map(c=>'$'+c.id+' · '+(messages[c.reason]||c.reason)));
  listDetails(target,'Ошибки связи и записи · '+data.failures.length,data.failures.map(f=>f.peer+' · '+f.error));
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
function render(){
  if(!data)return;
  if(!data.machines.some(m=>m.device===state.device))state.device=null;
  renderMachines();feedback();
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
get('query').oninput=e=>{state.query=e.target.value;get('results').scrollTop=0;render();};
get('all').onclick=()=>{state.attention=false;state.device=null;render();};
get('attention').onclick=()=>{state.attention=true;render();};
for(const [id,type] of Object.entries({settings:'settings',create:'create',check:'inspect',sync:'sync'}))get(id).onclick=()=>send(type);
window.addEventListener('message',e=>{
  if(e.data.type==='state'){
    data=e.data.data;
    if(e.data.select){
      state.id=e.data.select;state.query='';state.attention=false;state.device=null;get('query').value='';
    }
  }else if(e.data.type==='machine')state.device=e.data.device;
  render();
  if(e.data.select)get('results').querySelector('.active')?.scrollIntoView({block:'nearest'});
});
send('ready');
