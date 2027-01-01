'use strict'
;(()=>{
const $=s=>document.querySelector(s)
const {cards,chats,update,icon,visit,focus}=window.handoff
const phone=window.harborMobile
const dialog=$('#dialog'),body=$('#body')
const nonce=()=>crypto.randomUUID()
const el=(tag,cls='',text='')=>{
  const node=document.createElement(tag)
  if(cls)node.className=cls
  if(text)node.textContent=text
  return node
}
const btn=(text,handler,cls='')=>{
  const b=el('button',cls,text)
  b.type='button'
  b.onclick=handler
  return b
}
const row=(...children)=>{const r=el('div','row');r.append(...children);return r}
const save=(k,v)=>{try{localStorage.setItem('hd.'+k,JSON.stringify(v))}catch{}}
const get=(k,fallback)=>{try{return JSON.parse(localStorage.getItem('hd.'+k))??fallback}catch{return fallback}}
const basename=s=>String(s||'').split(/[\\/]/).filter(Boolean).pop()||'Проект'
const stateKey=(host,id)=>host+'@'+id
const remaining=ms=>new Promise(r=>setTimeout(r,ms))
let shortcuts
let session=sessionStorage.getItem('desk.session')||''
let device='',renewing
let workerControls=false,paused=false,changing=false,workerEpoch=0,afterStart
let stopped=false,hosts=[],toastTimer,modalId=0,mobile=false
let notifyOn=get('notifications',false)
const drafts=new Map()
const views=new Map()
const showDevice=host=>hosts.find(h=>h.id===host)
const slots=cards.map((c,i)=>{
  const query=s=>c.node.querySelector('.'+s)
  return {i,c,query,epoch:0,version:null,busy:false,older:[],nodes:new Map(),connected:false}
})
function toast(s){
  const n=$('#toast')
  n.hidden=false
  n.textContent=s
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>n.hidden=true,4500)
}
function gate(message){
  stopped=true
  $('#worker-controls')?.remove()
  window.harborCall?.stop()
  window.harborOffice?.close()
  $('#handoff-desk').hidden=true
  $('#gate').hidden=false
  $('#gate p').textContent=message
  for(const n of $('#gate').querySelectorAll('details,.retry'))n.hidden=false
  if(dialog.open)dialog.close()
  for(const s of slots){s.abort?.abort();s.media?.clear()}
  phone.silence()
}
function setSession(info){
  session=info.session
  sessionStorage.setItem('desk.session',session)
}
async function renew(){
  if(!renewing)renewing=call('resume').then(info=>{
    if(device&&info.device!==device){gate('Устройство изменилось. Открой Harbor заново.');throw Error('Доступ изменился.')}
    setSession(info)
  }).finally(()=>{renewing=null})
  return renewing
}
async function call(action,args={},signal,again=true){
  let r,v
  const generation=workerEpoch
  const submitted=session
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  const timer=setTimeout(cancel,action==='voice'?(args.op==='start'?34000:6500):action==='watch'&&args.rev?40000:action==='screen'?22000:action==='logout'?5000:85000)
  if(signal?.aborted)cancel()
  else signal?.addEventListener('abort',cancel,{once:true})
  try{
    r=await fetch('/api',{method:'POST',cache:'no-store',redirect:'error',signal:controller.signal,
      keepalive:action==='voice'&&args.op==='stop'||action==='office'&&args.op==='call'&&!!args.end,
      headers:{'Content-Type':'application/json','X-Handoff-Desk':'1','X-Desk-Session':session},
      body:JSON.stringify({...args,action})})
    if(r.status!==403)v=await r.json()
  }catch(error){
    if(signal?.aborted)throw error
    if(action==='voice')throw Error('Связь с Harbor прервалась. Проверьте подключение и чат.')
    if(['bootstrap','resume','unlock'].includes(action))throw Error('Проверь Tailscale и окно Harbor на основном ПК. Затем открой ссылку ещё раз.')
    if(action==='watch')throw Error('Нет связи с Desk. Пробую подключиться заново.')
    throw Error('Нет подтверждения от Desk. Проверьте подключение и историю, прежде чем отправить снова.')
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
  }
  if(r.status===403){
    if(action==='voice')throw Error('Проверьте доступ доверенного устройства в Harbor.')
    if(again&&location.protocol==='https:'&&action!=='unlock'&&action!=='resume'&&!stopped){
      if(submitted===session)await renew()
      // Only a read may be repeated after reauthentication. Preserve the draft
      // and leave all actions to the user if the previous result is uncertain.
      if(['bootstrap','watch','column','older','list','activity','desktops','queueItems','overview','resolveEvent'].includes(action))
        return call(action,args,signal,false)
      throw Error('Связь восстановлена. Проверь историю перед повтором действия.')
    }
    sessionStorage.removeItem('desk.session')
    gate(location.protocol==='https:'?'Проверь Tailscale. Для нового браузера или после отзыва доступа получи QR-код или приглашение через значок телефона в Harbor.':'Откройте раздел телефона в Codex Harbor на этом ПК.')
    throw Error('Сеанс закрыт.')
  }
  if(!r.ok&&v.paused&&!paused&&!changing&&!stopped&&generation===workerEpoch)pauseWorkers()
  if(!r.ok)throw Error(v.error||'Ошибка запроса.')
  return v
}
function modal(title){
  if(mobile)phone.silence()
  const token=++modalId
  $('#modal-heading').textContent=title
  body.replaceChildren()
  if(!dialog.open)dialog.showModal()
  return ()=>token===modalId&&dialog.open
}
$('#dismiss').onclick=()=>dialog.close()
dialog.addEventListener('close',()=>{if(!dialog.open){phone.silence();body.replaceChildren()}})
dialog.addEventListener('click',e=>{if(e.target===dialog&&e.clientX<dialog.getBoundingClientRect().left)dialog.close()})
function externalNotice(s,text){
  if(device&&phone.pushOn())return
  if(notifyOn&&window.Notification?.permission==='granted'&&(!document.hasFocus()||s.c.node.hidden)){
    try{
      const n=new Notification(chats[s.i].host+' · Codex Harbor',{body:text,tag:s.host+'-'+s.i,icon:'/icon.svg'})
      const {host,id}=s
      n.onclick=()=>{window.focus();showTarget({host,id},s,true);n.close()}
    }catch{}
  }
}
function deviceStatus(){
  const count=hosts.filter(h=>h.online).length
  const b=$('#devices')
  b.textContent=count+' / '+hosts.length+' ПК'
  b.dataset.status=count===hosts.length?'ready':'warn'
  b.title='Компьютеры и состояние подключения'
}
const choiceKey=(host,id)=>'model.'+device+'.'+stateKey(host,id)
const timeOf=(ts,full=false)=>Number.isFinite(ts)?new Date(ts).toLocaleString('ru-RU',
  {day:'2-digit',month:'2-digit',...(full?{year:'numeric'}:{}),hour:'2-digit',minute:'2-digit'}):'—'
function quota(w,full){
  const n=w.minutes
  const label=!n?'Лимит':n%1440===0?n/1440+'д':n%60===0?n/60+'ч':n+'м'
  const percent=Math.round((100-w.remaining)*10)/10
  return label+' '+percent+'%'+(w.reset?(full?' · сброс ':' ↻ ')+timeOf(w.reset,full):'')
}
function columnLabel(s){
  const {query:q,state:st,info}=s
  const pct=st?.contextPercent??info?.contextPercent
  const usage=q('hd-usage'),meter=q('hd-meter'),model=q('hd-model'),reload=q('hd-reload')
  const rows=info?.windows||[]
  const who=info?.label||'Профиль'
  const text=[who,...rows.map(w=>quota(w,true))].join(' · ')
  if(usage.title!=='Использовано · '+text){
    usage.replaceChildren(el('b','',who))
    for(const w of rows){
      const reset=w.reset?new Date(w.reset):null,today=reset&&reset.toDateString()===new Date().toDateString()
      const compact=reset?today?reset.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):
        reset.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'}):'—'
      const limit=el('span','window-quota',quota({...w,reset:null},false))
      limit.append(el('small','',' ↻ '+compact))
      usage.append(limit)
    }
    usage.title='Использовано · '+text
  }
  meter.textContent=Number.isFinite(pct)?'◔ '+pct+'%':'◔ —'
  meter.dataset.high=pct>=80
  model.textContent=[s.choice?.auto?'Авто':null,s.choice?.model||info?.model||st?.meta.model||'Модель',s.choice?.effort||info?.effort].filter(Boolean).join(' · ')+' ⌄'
  reload.disabled=!s.id||s.busy||s.refreshing
  reload.classList.toggle('loading',s.refreshing)
  for(const b of [usage,model,meter])b.disabled=!st
}
async function readColumn(s,force=false){
  if(!s.id||s.infoRequest||(!force&&Date.now()-s.infoTime<45000))return s.infoRequest
  const epoch=s.epoch
  s.infoTime=Date.now()
  s.infoRequest=call('column',{host:s.host,threadId:s.id},s.abort.signal).then(info=>{
    if(s.epoch===epoch){s.info=info;label(s)}
  }).catch(()=>{if(s.epoch===epoch){s.info=null;label(s)}})
    .finally(()=>{if(s.epoch===epoch)s.infoRequest=null})
  return s.infoRequest
}
async function columnDialog(s){
  const epoch=s.epoch,active=modal('Профиль и модель · '+chats[s.i].host)
  body.append(el('div','', 'Проверяю лимиты…'))
  await readColumn(s,true)
  if(!active()||s.epoch!==epoch)return
  const info=s.info,models=(info?.models||[]).filter(m=>m.efforts?.length)
  const pct=s.state?.contextPercent??info?.contextPercent
  body.replaceChildren(el('strong','',[info?.label||'Профиль недоступен',info?.plan].filter(Boolean).join(' · ')),
    el('div','quota-detail',basename(s.state.meta.cwd)+' · Контекст '+(Number.isFinite(pct)?pct+'%':'—')))
  if(!info?.windows?.length)body.append(el('div','quota-detail','Данные о лимитах недоступны'))
  for(const w of info?.windows||[])body.append(el('div','quota-detail','Использовано · '+quota(w,true)))
  const model=el('select','model-list'),effort=el('select','effort-list')
  model.setAttribute('aria-label','Модель');effort.setAttribute('aria-label','Усилие')
  model.add(new Option('Как в чате',''))
  model.add(new Option('Автовыбор по задаче','@auto'))
  for(const m of models)model.add(new Option(m.label,m.model))
  if(models.some(m=>m.model===s.choice?.model))model.value=s.choice.model
  if(s.choice?.auto)model.value='@auto'
  const options=()=>{
    const m=models.find(m=>m.model===model.value)
    effort.replaceChildren()
    if(model.value==='@auto'){
      for(const [key,label] of Object.entries({economy:'Экономный · до medium',balanced:'Сбалансированный · до max',thorough:'Углублённый · до ultra',persistent:'Длительные задачи · до persistent'}))
        effort.add(new Option(label,key))
      effort.disabled=false
      effort.value=s.choice?.auto||'balanced'
      return
    }
    const names={none:'Без рассуждения',minimal:'Минимальное',low:'Низкое',medium:'Среднее',high:'Высокое',xhigh:'Максимальное'}
    for(const level of m?.efforts||[])effort.add(new Option(names[level]||level,level))
    effort.disabled=!m
    const wanted=m&&s.choice?.model===m.model?s.choice.effort:m?.defaultEffort
    if(m?.efforts.includes(wanted))effort.value=wanted
  }
  model.onchange=options;options()
  body.append(el('p','','Для следующих сообщений с этого устройства в выбранном чате. Уточнения и очередь сохраняют текущую модель.'),model,effort)
  if(!models.length)body.append(el('p','','Список моделей пока недоступен. Проверьте версию Harbor на этом ПК.'))
  body.append(btn('Сохранить',()=>{
    if(s.epoch!==epoch||!active()){dialog.close();return}
    s.choice=model.value==='@auto'?{auto:effort.value}:model.value?{model:model.value,effort:effort.value}:null
    save(choiceKey(s.host,s.id),s.choice)
    dialog.close()
    columnLabel(s)
  },'choice-save'))
}
function label(s){
  const st=s.state,h=showDevice(s.host)
  const pending=st?.pending?.length
  const [color,text]=s.error?['wait','Нет связи']:!st?['working','Загрузка']:
    pending?['wait','Ждёт ответа']:st.turnId?['working','В работе']:st.queued?['working','В очереди']:
    st.warning?['wait','Проверьте']:st.observed?['working','Просмотр']:
    ['done',st.activity==='Готово'?'Готово':'На связи']
  const chat=chats[s.i]
  const subject=st?.meta.title||s.title||'Выбрать чат'
  const host=h?.name||'Этот ПК'
  if(chat.subject!==subject||chat.host!==host||chat.label!==text){
    update(s.i,{host,subject,state:color,label:text})
  }
  const q=s.query
  s.c.node.dataset.working=!!st?.turnId
  q('thread-pick').title=subject+' · Выбрать другой чат'
  columnLabel(s)
  q('hd-address').title=st?.meta.cwd||''
  const stop=q('stop')
  stop.hidden=!st?.turnId||!st.owned
  stop.disabled=s.busy||!s.connected
  const field=s.c.field
  field.disabled=!st
  field.placeholder=!st?'Ожидаю чат…':st.turnId?'Уточнить · '+host:'Ответить · '+host
  q('hd-send').title=st?.turnId?'Уточнить текущую задачу':'Отправить в '+host
  q('hd-send').setAttribute('aria-label',q('hd-send').title)
  s.media?.update()
  window.harborCall?.update(s)
  const canSend=s.connected&&st&&!s.busy&&!st.pending.length&&!s.media?.busy()&&(!!field.value.trim()||!!s.media?.images().length)
  q('hd-send').disabled=!canSend
  q('enqueue').disabled=!canSend
  q('new-thread').disabled=s.busy
  const hint=q('action-hint'),notice=q('notice')
  // Keep the focused action button alive while the text stream changes.
  const hintKey=JSON.stringify([s.id,host,pending,st?.pending[0]?.token,st?.queued,st?.turnId,st?.observed,st?.meta.cwd])
  if(s.hintKey!==hintKey){
    s.hintKey=hintKey
    hint.replaceChildren()
    if(pending){
      hint.append(btn('Ответить Codex'+(pending>1?' · '+pending:''),()=>review(s)),el('span','',st.pending[0].title))
    }else if(st?.queued)hint.append(btn('В очереди Codex · '+st.queued,()=>queueView(s)))
    else if(st?.turnId)hint.append(el('span','','Выполняется на '+host+' · '+basename(st.meta.cwd)))
    else if(st?.observed){
      const t=el('span','','Просмотр · история обновляется')
      t.title='Статус задачи из другого окна может запаздывать. Если чат занят, используйте очередь.'
      hint.append(t)
    }
    hint.hidden=!hint.childNodes.length
  }
  notice.replaceChildren()
  const msg=s.error||s.problem||st?.warning||(s.info?.next?'Есть продолжение этого чата.':'')||(!st?.turnId&&st?.activity==='Ошибка'?'Запрос завершился с ошибкой.':'')
  notice.hidden=!msg
  if(msg){
    notice.append(el('span','',msg+' '))
    if(s.error)notice.append(btn('Обновить',()=>resume(s)))
    else if(s.problem)notice.append(btn('Понятно',()=>{s.problem='';label(s)}))
    else if(s.info?.next)notice.append(btn('Открыть',()=>select(s,s.host,s.info.next,'')))
  }
}
// Tables render from text only, including escaped pipes and pipes in code.
function cells(line){
  let s=line.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'')
  const result=[]
  let at=0
  for(const match of s.matchAll(/`[^`]*`|\\\||\|/g)){
    if(match[0]!=='|')continue
    result.push(s.slice(at,match.index))
    at=match.index+1
  }
  result.push(s.slice(at))
  return result.map(v=>v.trim().replace(/\\\|/g,'|'))
}
function formatted(text){
  const box=el('div','text-part')
  const lines=text.replace(/\r\n?/g,'\n').split('\n')
  for(let i=0;i<lines.length;){
    const line=lines[i]
    if(line.startsWith('```')){
      const start=i++
      while(i<lines.length&&!lines[i].startsWith('```'))i++
      if(i<lines.length)i++
      box.append(inline(lines.slice(start,i).join('\n')))
      continue
    }
    if(line.includes('|')&&lines[i+1]?.includes('|')){
      const head=cells(line),align=cells(lines[i+1])
      if(head.length>1&&head.length<=32&&head.length===align.length&&align.every(x=>/^:?-{2,}:?$/.test(x))){
        const frame=el('div','table-scroll'),table=el('table')
        const add=(part,values,tag)=>{
          const tr=el('tr')
          for(const [j,rule] of align.entries()){
            const cell=el(tag)
            if(tag==='th')cell.scope='col'
            if(rule.endsWith(':'))cell.className=rule.startsWith(':')?'center':'right'
            cell.append(inline(values[j]||''))
            tr.append(cell)
          }
          part.append(tr)
        }
        add(table.createTHead(),head,'th')
        const content=table.createTBody()
        i+=2
        while(i<lines.length&&lines[i].includes('|')&&!lines[i].startsWith('```')){
          const row=cells(lines[i])
          if(row.length>head.length)break
          add(content,row,'td')
          i++
        }
        frame.tabIndex=0
        frame.append(table);box.append(frame)
        continue
      }
    }
    if(/^\s*(?:[-*+]|\d+\.)\s+/.test(line)){
      const ordered=/^\s*\d/.test(line)
      const list=el(ordered?'ol':'ul')
      if(ordered)list.start=parseInt(line,10)||1
      const rule=ordered?/^\s*\d+\.\s+/:/^\s*[-*+]\s+/
      while(i<lines.length&&rule.test(lines[i])){
        const item=el('li')
        item.append(inline(lines[i++].replace(rule,'')))
        list.append(item)
      }
      box.append(list);continue
    }
    if(/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line))box.append(el('hr'))
    else if(/^> /.test(line)){
      const quote=el('blockquote')
      quote.append(inline(line.slice(2)));box.append(quote)
    }else{
      box.append(inline(line))
      if(i+1<lines.length)box.append('\n')
    }
    i++
  }
  return box
}
function inline(text){
  const box=el('span')
  // Render the small chat Markdown subset using text nodes. No HTML, images,
  // file links or active output from a repository are executed in the page.
  const re=/(```[^\n]*\n[\s\S]*?(?:```|$)|`[^`\n]+`|\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w)|(?<!\w)_[^_\n]+_(?!\w)|\*[^*\n]+\*|^#{1,4} [^\n]+|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/gm
  let at=0
  for(const match of text.matchAll(re)){
    const v=match[0]
    box.append(text.slice(at,match.index))
    if(v.startsWith('```')){
      const code=v.slice(v.indexOf('\n')+1).replace(/```$/,'')
      const pre=el('pre')
      pre.append(btn('Копировать',async()=>{
        try{await navigator.clipboard.writeText(code);toast('Скопировано')}catch{toast('Выделите текст для копирования.')}
      },'copy'),code)
      box.append(pre)
    }else if(v.startsWith('**')||v.startsWith('__'))box.append(el('strong','',v.slice(2,-2)))
    else if(v.startsWith('_')||v.startsWith('*'))box.append(el('em','',v.slice(1,-1)))
    else if(v.startsWith('`'))box.append(el('code','',v.slice(1,-1)))
    else if(v.startsWith('#'))box.append(el('span','subhead',v.replace(/^#+ /,'')))
    else{
      const split=v.indexOf('](')
      const a=el('a','',v.slice(1,split))
      a.href=v.slice(split+2,-1)
      a.target='_blank'
      a.rel='noopener noreferrer'
      box.append(a)
    }
    at=match.index+v.length
  }
  box.append(text.slice(at))
  return box
}
function message(m){
  if(m.role==='call')return el('div','hd-note hd-call-note',m.text)
  if(m.role==='user')return el('article','hd-bubble',m.text)
  if(m.role==='activity')return el('div','hd-note',m.text)
  const n=el('article')
  const who=el('div','hd-who')
  who.innerHTML=icon('mark',16)+'Codex'
  if(m.phase==='commentary')who.append(el('span','','Ход работы'))
  if(mobile&&m.text)phone.reader(who,m.text)
  n.append(who,formatted(m.text))
  return n
}
const isBottom=log=>log.scrollHeight-log.scrollTop-log.clientHeight<48
function renderFeed(s,{first=false,prepend=false}={}){
  const {log}=s.c
  const follow=first||isBottom(log)
  const top=log.scrollTop,height=log.scrollHeight
  const unique=new Map()
  for(const m of [...s.older,...s.state.messages])if(m.text)unique.set(m.key,m)
  const keep=new Map(),items=[]
  if(s.cursor)items.push(s.olderButton??=btn('Загрузить предыдущие',()=>loadMore(s),'older'))
  else s.olderButton?.remove()
  for(const [key,m] of unique){
    let cached=s.nodes.get(key)
    if(!cached||cached.text!==m.text||cached.phase!==m.phase||cached.role!==m.role){
      const previous=cached?.node
      cached={text:m.text,role:m.role,phase:m.phase,node:message(m)}
      cached.node.dataset.message=key
      if(previous?.parentNode===log)previous.replaceWith(cached.node)
    }
    items.push(cached.node)
    keep.set(key,cached)
  }
  for(const [key,cached] of s.nodes)if(!keep.has(key))cached.node.remove()
  if(!items.length)items.push(s.placeholder??=el('div','placeholder','Задайте первую задачу для этого проекта.'))
  else s.placeholder?.remove()
  // Keep the DOM, text selection and scroll anchor stable as deltas arrive.
  items.forEach((n,i)=>{if(log.children[i]!==n)log.insertBefore(n,log.children[i]||null)})
  while(log.children.length>items.length)log.lastChild.remove()
  s.nodes=keep
  log.scrollTop=prepend?top+log.scrollHeight-height:follow?log.scrollHeight:top
  if(first&&s.restoreView){
    const saved=s.restoreView
    s.restoreView=null
    const anchor=keep.get(saved.anchor)?.node
    if(!saved.pin)log.scrollTop=anchor?anchor.offsetTop-saved.delta:saved.top
  }
  if(s.c.node.hidden){
    for(const k of Object.keys(s.c.positions)){
      if(s.c.positions[k]==='end')delete s.c.positions[k]
    }
  }else s.c.pin=isBottom(log)
  s.query('jump').hidden=isBottom(log)
}
async function loadMore(s){
  if(!s.cursor||s.paging)return
  const epoch=s.epoch
  s.paging=true
  try{
    const r=await call('older',{host:s.host,threadId:s.id,cursor:s.cursor})
    if(epoch!==s.epoch)return
    s.cursor=r.older
    s.older=r.messages.concat(s.older)
    renderFeed(s,{prepend:true})
  }catch(e){if(epoch===s.epoch)toast(e.message)}
  finally{s.paging=false}
}
function persistSlots(){
  save(device?'slots.'+device:'slots',slots.map(s=>({host:s.host,id:s.id})))
}
function draft(s){
  if(!s.host||!s.id||!s.state)return
  const key=(device?device+'.':'')+stateKey(s.host,s.id)
  if(s.c.field.value)drafts.set(key,s.c.field.value)
  else drafts.delete(key)
  try{
    if(s.c.field.value)sessionStorage.setItem('desk.draft.'+key,s.c.field.value)
    else sessionStorage.removeItem('desk.draft.'+key)
  }catch{}
}
function remember(s){
  if(!s.id||!s.state)return
  const {log,positions,pin}=s.c,key=stateKey(s.host,s.id)
  const anchor=Array.from(log.children).find(n=>n.dataset.message&&n.getBoundingClientRect().bottom>log.getBoundingClientRect().top)
  views.delete(key)
  views.set(key,{positions,pin,top:log.scrollTop,anchor:anchor?.dataset.message,delta:anchor?.offsetTop-log.scrollTop,
    extra:s.older,cursor:s.cursor,photos:s.media?.images()||[],dictated:s.dictated,voice:s.voice})
  if(views.size>12)views.delete(views.keys().next().value)
}
function select(s,host,id,title){
  if(s.busy||s.media?.busy())return toast('Дождись завершения отправки или ввода.')
  if(slots.some(other=>other!==s&&other.host===host&&other.id===id)){
    const other=slots.find(other=>other.host===host&&other.id===id)
    visit(other.i)
    toast('Чат уже открыт. Перешёл к его карточке.')
    return
  }
  draft(s)
  remember(s)
  window.harborCall?.leaving(s)
  if(mobile&&s.c.node.classList.contains('hd-active'))phone.silence()
  s.media?.clear()
  s.abort?.abort()
  const c=s.c
  Object.assign(s,{host,id,title,epoch:s.epoch+1,connected:false,state:null,cursor:null,version:null,
    error:'',problem:'',older:[],nodes:new Map(),abort:new AbortController(),
    info:null,infoTime:0,infoRequest:null,refreshing:false,force:true,choice:get(choiceKey(host,id),null)})
  const saved=views.get(stateKey(host,id))
  c.positions=saved?.positions||{}
  s.restoreView=saved
  s.paging=false
  c.pin=saved?.pin??true
  if(saved?.extra.length)s.older=saved.extra
  c.log.replaceChildren(el('div','placeholder','Открываю историю…'))
  const key=(device?device+'.':'')+stateKey(host,id)
  c.field.value=drafts.get(key)||sessionStorage.getItem('desk.draft.'+key)||''
  if(mobile){
    s.dictated=!!saved?.dictated&&!!c.field.value
    s.voice=saved?.voice||phone.track()
  }
  if(saved?.photos.length)s.media?.restore(saved.photos)
  label(s)
  persistSlots()
  watch(s,s.epoch)
}
async function watch(s,epoch){
  let failures=0
  while(!stopped&&s.epoch===epoch){
    try{
      const force=s.force
      const result=await call('watch',{host:s.host,threadId:s.id,rev:s.version,compact:true,force,slot:s.i},s.abort.signal)
      if(s.epoch!==epoch||stopped)return
      const first=!s.state,old=s.state
      if(force)s.force=false
      if(force||Date.now()-s.infoTime>60000)void readColumn(s,force)
      if(!result.same&&result.meta.id!==s.id)throw Error('Получен другой чат.')
      if(!result.same){
        if(result.base!==undefined){
          if(!old||result.base!==s.version||result.base!==old.rev||!Number.isSafeInteger(result.keep)||
              result.keep<1||result.keep>old.messages.length){
            s.version=null
            continue
          }
          const prefix=old.messages.slice(0,result.keep)
          if(result.append){
            const last=prefix.at(-1)
            prefix[prefix.length-1]={...last,text:last.text+result.append}
          }
          result.messages=prefix.concat(result.messages)
        }
        const continuous=s.connected&&s.version!==null
        s.state=result
        if(s.review&&!result.pending.some(p=>p.token===s.review.token)){
          if(s.review.active())dialog.close()
          s.review=null
        }
        s.version=result.rev
        if(first||!s.older.length)s.cursor=first&&s.restoreView?.extra.length?s.restoreView.cursor:result.older
        s.connected=result.online
        s.error=s.connected?'':'Связь с компьютером прервана.'
        showDevice(s.host).online=s.connected
        if(result.pending.length&&!old?.pending.length)externalNotice(s,'Codex ждёт ответа')
        if(old?.turnId&&result.online&&!result.turnId&&['Готово','Ошибка','Остановлено'].includes(result.activity))
          externalNotice(s,result.activity)
        label(s)
        renderFeed(s,{first})
        if(s.refreshing){
          s.refreshing=false
          s.c.log.scrollTop=s.c.log.scrollHeight
          s.c.pin=true
          s.c.positions={last:'end'}
          s.query('jump').hidden=true
          columnLabel(s)
          toast('Переписка обновлена · '+chats[s.i].host)
        }
        if(continuous)s.voice?.changed(s,old)
      }else if(failures){
        s.connected=true
        s.error=''
        showDevice(s.host).online=true
        label(s)
      }
      failures=0
      deviceStatus()
      await remaining(135)
    }catch(error){
      if(stopped||s.epoch!==epoch)return
      s.connected=false
      s.error=error.message
      s.refreshing=false
      s.version=null
      showDevice(s.host).online=false
      if(!s.state)s.c.log.replaceChildren(el('div','placeholder','Выберите чат или проверьте связь с компьютером.'))
      label(s)
      deviceStatus()
      await remaining(Math.min(30000,2000*2**Math.min(4,failures++)))
    }
  }
}
async function list(host,opts={}){
  try{
    const result=await call('list',{host,...opts})
    showDevice(host).online=true
    return result
  }catch(e){showDevice(host).online=false;throw e}
  finally{deviceStatus()}
}
function resume(s,manual=false){
  if(s.busy||paused)return
  if(s.id){
    s.abort?.abort()
    s.abort=new AbortController()
    s.version=null
    s.force=true
    s.infoRequest=null
    s.paging=false
    s.refreshing=manual
    if(manual){
      s.older=[]
      s.restoreView=null
    }
    columnLabel(s)
    watch(s,++s.epoch)
  }else connect(s,showDevice(s.host),null)
}
async function connect(s,host,pin){
  if(paused)return
  if(!host){s.c.log.replaceChildren(btn('Выбрать чат',()=>picker(s)));s.title='Свободная карточка';label(s);return}
  s.host=host.id
  if(pin)s.id=pin.id
  const epoch=++s.epoch
  label(s)
  try{
    const r=await list(host.id,{force:true})
    if(epoch!==s.epoch)return
    const chosen=pin||r.data.find(t=>!slots.some(other=>other!==s&&other.host===host.id&&other.id===t.id))
    if(chosen)select(s,host.id,chosen.id,chosen.title)
    else{s.title='Выбрать чат';s.c.log.replaceChildren(btn('Открыть список',()=>picker(s)));label(s)}
  }catch(e){
    if(epoch!==s.epoch)return
    s.error=e.message
    s.c.log.replaceChildren(el('div','placeholder','Компьютер пока недоступен.'))
    label(s)
    setTimeout(()=>{if(s.epoch===epoch&&!stopped)connect(s,host,pin)},20000)
  }
}
async function perform(s,action,more={}){
  if(s.busy||!s.connected||!s.state)return false
  s.busy=true
  s.problem=''
  label(s)
  try {
    return await call(action,{host:s.host,threadId:s.id,cwd:s.state.meta.cwd,
      expectedTurnId:s.state.turnId,...more,nonce:more.nonce||nonce()})
  }catch(e){s.problem=e.message;return false}
  finally{s.busy=false;label(s)}
}
async function send(s,queue=false){
  const text=s.c.field.value
  const images=s.media?.images()||[]
  if((!text.trim()&&!images.length)||s.media?.busy()||!s.connected||s.busy||!s.state||s.state.pending.length)return
  const type=queue?'queue':s.state.turnId?'steer':'send'
  if(queue&&!confirm('Добавить сообщение в очередь Codex на '+chats[s.i].host+'? Оно будет ждать обработки этим чатом.'))return
  const id=nonce()
  const request=perform(s,type,{nonce:id,text,choice:type==='send'?s.choice:undefined,images:images.length?images:undefined})
  if(s.dictated)s.voice?.sent(request,id)
  const ok=await request
  if(ok){
    s.media?.clear()
    s.dictated=false
    if(s.c.field.value===text)s.c.field.value=''
    draft(s)
    label(s)
    s.c.log.scrollTop=s.c.log.scrollHeight
    if(queue)toast('Добавлено в очередь Codex. Запуск зависит от активного клиента.')
    else if(ok.selection)toast('Авто · '+ok.selection.model+' · '+ok.selection.effort+' · '+ok.selection.reason)
    else toast(type==='steer'?'Уточнение принято':'Принято · '+chats[s.i].host)
  }
  if(!mobile||s.c.node.classList.contains('hd-active'))s.c.field.focus({preventScroll:true})
}
async function queueView(s){
  const active=modal(chats[s.i].host+' · Очередь Codex')
  body.append(el('p','muted','Сообщения ждут обработки активным клиентом. Если чат уже закрыт, откройте его на исходном компьютере.'))
  const error=el('p','error')
  body.append(error)
  try{
    const {items}=await call('queueItems',{host:s.host,threadId:s.id})
    if(!active())return
    if(!items.length)body.append(el('p','','Очередь пуста.'))
    for(const job of items){
      body.append(el('pre','',job.text),btn('Убрать из очереди',async e=>{
        if(!confirm('Убрать это сообщение из очереди Codex на '+chats[s.i].host+'?'))return
        e.currentTarget.disabled=true
        const ok=await perform(s,'cancelQueued',{jobId:job.id})
        if(!active())return
        if(ok)queueView(s)
        else error.textContent=s.problem||'Проверьте очередь.'
      }))
    }
  }catch(e){if(active())error.textContent=e.message}
}
function review(s){
  const q=s.state?.pending[0]
  if(!q)return
  const active=modal(chats[s.i].host+' · '+q.title)
  s.review={token:q.token,active}
  body.append(el('strong','',s.state.meta.title),el('div','path',s.state.meta.cwd))
  const error=el('div','error')
  const controls=row()
  const answers=Object.create(null)
  const reply=async yes=>{
    if(!active()||!s.state?.pending.some(p=>p.token===q.token)){dialog.close();return}
    const data=Object.fromEntries(Object.entries(answers).map(([k,node])=>[k,node.value]))
    if(Object.values(data).some(x=>!x.trim())){error.textContent='Ответьте на все вопросы.';return}
    const ok=await perform(s,'reply',{token:q.token,accept:yes,answers:data})
    if(!active())return
    if(ok)dialog.close()
    else error.textContent=s.problem||'Запрос уже закрыт.'
  }
  if(q.kind==='questions'){
    for(const f of q.questions){
      const input=el('input')
      input.type=f.secret?'password':'text'
      input.autocomplete='off'
      input.placeholder='Свой ответ'
      input.maxLength=6000
      answers[f.id]=input
      body.append(el('p','',f.label))
      for(const opt of f.options){
        const b=btn(opt.label,()=>{input.value=opt.label;input.focus()},'option')
        if(opt.description)b.append(el('small','',opt.description))
        body.append(b)
      }
      body.append(input)
    }
    controls.append(btn('Отправить ответы',()=>reply(true),'primary'))
  }else{
    body.append(el('pre','',q.details||'Недостаточно данных для безопасного подтверждения.'))
    controls.append(btn('Отклонить',()=>reply(false)))
    if(q.allow)controls.append(btn(q.title.includes('разрешений')?'Разрешить на этот ход':'Разрешить один раз',()=>reply(true),'primary'))
  }
  body.append(error,controls)
}
function showTarget(t,preferred,zoom=false){
  const found=slots.find(s=>s.host===t.host&&s.id===t.id)
  const s=found||preferred||slots.find(s=>s.host===t.host)||slots.find(s=>!s.busy&&!s.state?.pending.length)
  if(!showDevice(t.host)||!s)return toast('Проверь доступ к компьютеру чата.')
  if(!found&&(s.busy||s.media?.busy()))return toast('Заверши ввод и открой событие в журнале.')
  if(dialog.open)dialog.close()
  if(!found)select(s,t.host,t.id,t.title)
  if(zoom)focus(s.i)
  else visit(s.i)
}
async function openEvent(ref){
  if(!device||!/^[a-f0-9]{32}$/.test(ref))return
  try{showTarget(await call('resolveEvent',{ref}),null,true)}
  catch(e){toast(e.message)}
}
function places(){
  const active=modal('Рабочие места'),key='places.'+(device||'desk')
  const items=get(key,[])
  const name=el('input')
  name.placeholder='Название набора чатов';name.maxLength=48
  const changed=rows=>{
    save(key,rows)
    if(JSON.stringify(get(key,null))!==JSON.stringify(rows))return toast('Проверь свободное место в браузере.')
    places()
  }
  body.append(row(name,btn('Сохранить',()=>{
    const title=name.value.trim(),layout=window.handoff.snapshot()
    if(!title||items.some(x=>x.title===title)||items.length>=16)return toast('Выбери новое название. Лимит — 16 наборов.')
    if(!layout||slots.some(s=>!s.id||!s.state))return toast('Открой три чата и заверши настройку панелей.')
    changed([...items,{title,layout,pins:slots.map(s=>({host:s.host,id:s.id}))}])
  },'place-save')),el('small','muted','Сохраняются три чата, размеры панелей и фокус в этом браузере.'))
  for(const item of items)body.append(row(btn(item.title,async()=>{
    const epoch=slots.map(s=>s.epoch)
    try{
      if(item.pins.length!==3||new Set(item.pins.map(p=>stateKey(p.host,p.id))).size!==3||
        item.pins.some(t=>!showDevice(t.host)))throw Error('Проверь компьютеры этого набора.')
      const chats=await Promise.all(item.pins.map(t=>call('checkChat',{host:t.host,threadId:t.id})))
      if(!active())return
      if(!window.handoff.snapshot()||slots.some((s,i)=>s.busy||s.media?.busy()||s.epoch!==epoch[i]))
        return toast('Заверши ввод и открой набор заново.')
      // Store all drafts first. A swap must not trigger the single-tab jump.
      for(const s of slots){draft(s);remember(s);s.abort?.abort();s.state=null;s.id=null}
      for(const [i,t] of item.pins.entries())select(slots[i],t.host,t.id,chats[i].title)
      window.handoff.apply(item.layout)
      dialog.close()
    }catch(e){if(active())toast(e.message)}
  },'place-open'),btn('Удалить',()=>{if(confirm('Удалить набор «'+item.title+'»? Чаты сохранятся.'))changed(items.filter(x=>x!==item))})))
}
const fileHash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('')
async function files(s){
  const active=modal('Файлы чата · '+chats[s.i].host)
  const {host,id:threadId,epoch}=s
  const valid=()=>active()&&s.epoch===epoch&&device&&!stopped
  const transfer=p=>{
    if(!valid())throw Error('Передача остановлена.')
    return call('exchange',{...p,host,threadId})
  }
  const status=el('small','muted','Получаю список…')
  body.append(status)
  let busy=false
  async function run(fn){
    if(busy||!valid())return
    busy=true
    try{await fn()}catch(e){status.textContent=e.message+' Обнови список перед повтором.'}finally{busy=false}
  }
  try{
    const list=await transfer({op:'list'})
    if(!valid())return
    const input=el('input');input.type='file';input.hidden=true
    const path=el('code','',list.dir)
    path.style.overflowWrap='anywhere'
    status.textContent='Файлы остаются на ПК чата. До 16 МиБ на файл. Файл можно передать в работу, вставив его путь в сообщение.'
    body.append(path,row(input,btn('Отправить файл',()=>input.click()),btn('Обновить',()=>{if(!busy)files(s)})))
    const insert=file=>{
      if(!valid()||s.busy||!s.state)return toast('Открой файлы заново после подключения.')
      s.c.field.value+=(s.c.field.value?'\n':'')+file
      draft(s);label(s);dialog.close();visit(s.i)
    }
    const progress=(pos,n)=>{status.textContent='Передача · '+Math.floor(100*pos/n)+'%'}
    input.onchange=()=>run(async()=>{
      const f=input.files[0];input.value=''
      if(!f)return
      if(!f.size||f.size>list.size)throw Error('Выбери непустой файл до 16 МиБ.')
      const data=new Uint8Array(await f.arrayBuffer()),digest=await fileHash(data)
      const {token,block}=await transfer({op:'begin',name:f.name,bytes:f.size,digest})
      if(!token||block!==192*1024)throw Error('Обнови Harbor.')
      let next
      for(let offset=0;offset<data.length;offset+=block){
        const end=Math.min(offset+block,data.length)
        let raw=''
        for(let i=offset;i<end;i+=8192)raw+=String.fromCharCode(...data.subarray(i,Math.min(end,i+8192)))
        next=await transfer({op:'append',token,offset,part:btoa(raw)})
        if(next.offset!==end)throw Error('Проверь размер файла.')
        progress(end,data.length)
      }
      if(next.digest!==digest)throw Error('Файл не подтверждён.')
      if(!valid())return
      status.textContent='Файл сохранён и проверен.'
      body.append(row(el('strong','',f.name),btn('Вставить путь в чат',()=>insert(next.file))))
    })
    for(const f of list.files){
      const line=row(btn(f.name+' · '+Math.ceil(f.bytes/1024)+' КБ',()=>run(async()=>{
        if(f.bytes<=0||f.bytes>16*1024*1024||list.block!==192*1024)throw Error('Проверь размер файла.')
        const data=new Uint8Array(f.bytes)
        let digest
        for(let offset=0;offset<f.bytes;offset+=list.block){
          const r=await transfer({op:'read',offset,name:f.name})
          if(!offset)digest=r.digest
          const part=Uint8Array.from(atob(r.part),c=>c.charCodeAt(0))
          if(r.bytes!==f.bytes||part.length!==Math.min(list.block,f.bytes-offset))throw Error('Файл изменился.')
          data.set(part,offset);progress(offset+part.length,f.bytes)
        }
        if(await fileHash(data)!==digest||!valid())throw Error('Не удалось проверить файл.')
        const a=el('a','','Сохранить копию')
        a.href=URL.createObjectURL(new Blob([data],{type:'application/octet-stream'}))
        a.download=f.name;line.append(a)
        setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},120000)
        status.textContent='Файл проверен. Нажми «Сохранить копию».'
      })),btn('В чат',()=>insert(list.dir+'\\'+f.name)))
      body.append(line)
    }
  }catch(e){status.textContent=e.message}
}
function overview(s,events=false){
  const active=modal(events?'Пока меня не было':'Вкладки VS Code')
  const labels={done:'Ответ готов',failed:'Ошибка',question:'Ждёт ответа',working:'В работе',idle:'Открыт'}
  const controls=row(btn(events?'Вкладки VS Code':'Журнал событий',()=>overview(s,!events)),
    btn('Все чаты',()=>picker(s)),btn('Обновить',()=>overview(s,events)))
  const results=el('div','threads live-feed'),status=el('small','muted','Проверяю компьютеры…')
  controls.append(btn('Рабочие места',places,'places'))
  if(device&&s.id)controls.append(btn('Файлы',()=>files(s),'exchange'))
  body.append(controls,status,results)
  const rows=new Map(),errors=new Map()
  function paint(){
    const entries=[...rows.values()].flat()
    if(events)entries.sort((a,b)=>b.at-a.at)
    else entries.sort((a,b)=>Number(b.host===s.host)-Number(a.host===s.host))
    const info=entries.length?(events?'Последние семь дней':'Открытые чаты по компьютерам'):(events?'Новых событий нет':'Нет открытых вкладок')
    status.textContent=[info,...errors.values()].join(' · ')
    const pos=results.scrollTop
    results.replaceChildren(...entries.map(t=>{
      const b=btn('',()=>showTarget(t,s),'thread')
      b.dataset.event=t.kind||t.status
      if(!events&&s.id===t.id&&s.host===t.host)b.classList.add('picked')
      const time=events?new Date(t.at).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'}):''
      b.append(el('strong','',t.title),el('small','',[showDevice(t.host).name,labels[t.kind||t.status],time].filter(Boolean).join(' · ')))
      return b
    }))
    results.scrollTop=pos
  }
  for(const h of hosts)void (async()=>{
    let prev
    while(active()){
      try{
        const r=await call('overview',{host:h.id})
        if(!active())return
        const data=r[events?'events':'tabs'],stamp=JSON.stringify(data)
        const restored=errors.delete(h.id)
        if(r.unsaved)errors.set(h.id,h.name+' · журнал в памяти')
        if(stamp!==prev||restored){
          prev=stamp
          rows.set(h.id,data.map(t=>({...t,host:h.id})))
          paint()
        }
      }catch(e){if(active()){errors.set(h.id,h.name+' · '+e.message);paint()}return}
      await remaining(5000)
    }
  })()
}
function picker(s,create=false,initialHost){
  if(s.busy)return
  const active=modal(create?'Новый чат в проекте':'Открыть чат в карточке')
  let selected=initialHost||s.host||hosts[0].id
  let seq=0,timer
  const tabs=el('div','tabs'),search=el('input'),results=el('div','threads')
  search.type='search'
  search.placeholder='Поиск по названию чата'
  const note=el('p','muted',create?'Проект и папка берутся с выбранного компьютера. Режим записи в рабочую папку с запросом разрешений.':'Выберите компьютер и диалог. При открытии задачи не запускаются.')
  const controls=row(btn(create?'К чатам':'Новый чат',()=>picker(s,!create,selected)),btn('Обновить',()=>load(false,true)))
  if(mobile&&!create)body.append(row(btn('Вкладки VS Code',()=>overview(s)),btn('Журнал событий',()=>overview(s,true))))
  body.append(tabs,search,note,results,controls)
  const seen=new Set()
  let cursor
  async function load(more=false,force=false){
    clearTimeout(timer)
    const n=++seq,host=selected
    for(const tab of tabs.children)tab.classList.toggle('picked',tab.dataset.id===host)
    if(!more){results.replaceChildren();seen.clear();cursor=null}
    const wait=el('p','muted','Загружаю…')
    results.append(wait)
    try{
      const data=await list(host,{cursor:more?cursor:null,search:search.value.trim()||null,force})
      if(!active()||n!==seq)return
      wait.remove()
      for(const item of data.data){
        const key=create?item.cwd:item.id
        if(!key||seen.has(key))continue
        seen.add(key)
        const b=btn('',async()=>{
          if(s.busy)return
          if(!create){
            dialog.close()
            select(s,host,item.id,item.title)
            return
          }
          b.disabled=true
          try{
            const next=await call('create',{host,base:item.id,cwd:item.cwd,nonce:nonce()})
            if(active()){
              dialog.close()
              select(s,host,next.id,next.title)
            }
          }catch(e){note.textContent=e.message;note.className='error'}
          finally{b.disabled=false}
        },'thread')
        if(!create&&host===s.host&&item.id===s.id)b.classList.add('picked')
        b.append(el('strong','',create?basename(item.cwd):item.title))
        const date=item.updatedAt?new Date(item.updatedAt*1000).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'}):''
        b.append(el('small','',create?item.cwd:[date,basename(item.cwd),item.model].filter(Boolean).join(' · ')))
        b.title=item.cwd
        results.append(b)
      }
      cursor=data.next
      if(cursor){
        const next=btn('Ещё чаты',()=>{next.remove();load(true)})
        results.append(next)
      }else if(!seen.size)results.append(el('p','muted','Ничего не найдено. Проверьте проект и профиль Codex.'))
    }catch(error){if(active()&&n===seq)wait.replaceWith(el('p','error',error.message))}
  }
  for(const h of hosts){
    const t=btn(h.name,()=>{selected=h.id;search.value='';load()})
    t.dataset.id=h.id
    tabs.append(t)
  }
  search.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>load(),300)}
  load()
  search.focus()
}
async function activity(){
  const open=$('#running')
  let pending=new Set()
  while(!stopped){
    if(paused){await remaining(2000);continue}
    try{
      const {tasks}=await call('activity')
      if(stopped)return
      const background=tasks.filter(t=>!slots.some(s=>s.id===t.id&&s.host===t.host))
      const waiting=background.filter(t=>t.pending)
      const next=new Set(waiting.map(t=>stateKey(t.host,t.id)))
      for(const t of waiting){
        if(pending.has(stateKey(t.host,t.id)))continue
        toast(showDevice(t.host).name+' · Codex ждёт ответа в другом чате')
      }
      pending=next
      open.hidden=!background.length
      open.textContent=waiting.length?'Ждут ответа · '+waiting.length:'В фоне · '+background.length
      open.onclick=()=>{
        modal('Задачи в других чатах')
        body.append(el('p','muted','Выберите задачу, чтобы открыть её в свободной карточке. Черновики сохранятся в этом окне.'))
        for(const t of background){
          const b=btn('',()=>{
            const free=slots.filter(s=>!s.busy&&!s.state?.pending.length&&!s.state?.turnId)
            const card=free.find(s=>s.host===t.host)||free[0]||slots.find(s=>!s.busy)
            if(!card)return
            dialog.close()
            select(card,t.host,t.id,t.title)
            visit(card.i)
          },'thread')
          b.append(el('strong','',showDevice(t.host).name+' · '+(t.pending?'Нужен ответ':'В работе')),el('small','',t.title))
          body.append(b)
        }
      }
    }catch{}
    await remaining(4500)
  }
}
async function screenView(h){
  const active=modal('Экран · '+h.name)
  const img=el('img'),status=el('p','muted','Запрашиваю разрешение на ПК…')
  const quality=el('select')
  for(const [key,name] of [['preview','Обзор · раз в 3 с'],['live','Эфир'],['large','Детали']])quality.add(new Option(name,key))
  const id=nonce()
  let closed=false
  function stop(){
    if(closed)return
    closed=true;img.removeAttribute('src')
    call('screen',{host:h.id,mode:'stop',id}).catch(()=>{})
    document.removeEventListener('visibilitychange',hide)
    dialog.removeEventListener('close',stop)
  }
  function hide(){if(document.hidden){stop();if(active())dialog.close()}}
  dialog.addEventListener('close',stop)
  document.addEventListener('visibilitychange',hide)
  img.style.width='100%'
  img.alt='Рабочий стол';img.hidden=true
  body.append(row(quality,btn('Стоп',()=>{stop();dialog.close()})),status,img)
  while(!closed&&active()&&!document.hidden){
    try{
      const m=await call('screen',{host:h.id,mode:quality.value,id})
      if(closed||!active())break
      if(m.waiting)status.textContent='Подтверди показ на ПК. Сеанс до 15 минут.'
      else{img.src=m.image;img.hidden=false;status.textContent='Кадр в '+new Date().toLocaleTimeString('ru-RU')}
      await remaining(m.waiting?750:quality.value==='preview'?3000:160)
    }catch(e){status.textContent=e.message;break}
  }
  stop()
}
function workerReport(rows){
  const labels={off:'уже отключён',idle:'свободен, завершается',shared:'работает в другом окне',
    busy:'остался работать',detached:'отключён, ожидает простоя',ready:'на связи',
    checking:'проверяется',unavailable:'нет связи'}
  const list=el('div','worker-report')
  for(const item of rows||[]){
    const h=showDevice(item.id)
    if(h)list.append(el('div','',h.name+' · '+(labels[item.state]||'проверь связь')+(item.version?' · '+item.version:'')))
  }
  return list
}
function pauseWorkers(results){
  if(stopped)return
  paused=true
  window.harborOffice?.close()
  workerEpoch++
  for(const s of slots){s.epoch++;s.abort?.abort()}
  if(dialog.open)dialog.close()
  phone.silence()
  $('#handoff-desk').hidden=true
  $('#gate').hidden=false
  $('#gate p').textContent=workerControls?'Чаты на паузе. Мобильный вход Harbor работает.':'Подключения приостановлены владельцем Harbor.'
  $('#worker-controls')?.remove()
  const area=el('div')
  area.id='worker-controls'
  area.append(workerReport(results))
  if(workerControls)area.append(btn('Запустить Harbor на всех ПК',e=>changeWorkers('start',e.currentTarget,area),'retry'))
  $('#gate').append(area)
}
async function changeWorkers(op,button,area){
  if(changing||stopped||!workerControls)return
  changing=true
  button.disabled=true
  const label=button.textContent
  button.textContent=op==='start'?'Подключаю компьютеры…':'Проверяю задачи…'
  area.querySelector('.worker-report')?.remove()
  try{
    const result=await call('workers',{op})
    if(stopped)return
    if(result.paused){pauseWorkers(result.results);return}
    if(!paused){area.append(workerReport(result.results));return}
    paused=false
    workerEpoch++
    $('#worker-controls')?.remove()
    $('#gate').hidden=true
    $('#handoff-desk').hidden=false
    const start=afterStart
    afterStart=null
    if(start)start()
    else for(const s of slots)resume(s)
    toast(Array.from(workerReport(result.results).children,n=>n.textContent).join(' · ')||'Подключения возобновлены.')
  }catch(e){if(!stopped)area.append(el('div','worker-report',e.message))}
  finally{changing=false;button.disabled=false;button.textContent=label}
}
function openOffice(startCall=false){
  if(!device||!window.harborOffice||paused)return toast('Открой доверенный мобильный вход и запусти Harbor.')
  if(window.harborCall?.active)return toast('Сначала заверши прямой звонок.')
  if(slots.some(s=>s.media?.busy()))return toast('Сначала закончи диктовку.')
  window.harborOffice.close()
  modal('Harbor')
  const root=el('div','')
  body.append(root)
  dialog.classList.add('of-modal')
  const close=window.harborOffice.start(root,{rpc:args=>call('office',args),phone:true,startCall,formatted,
    voice:(args,signal)=>call('voice',args,signal,false),
    target:t=>{dialog.close();showTarget(t,null,true)}})
  dialog.addEventListener('close',()=>{close();dialog.classList.remove('of-modal')},{once:true})
}
function preferences(){
  const active=modal('Компьютеры и настройки')
  if(shortcuts)body.append(row(btn('Вызов через Siri',shortcuts.render),btn('Оркестратор',()=>openOffice())))
  if(workerControls){
    const area=el('section','workers')
    area.append(row(btn('Запустить на всех ПК',e=>changeWorkers('start',e.currentTarget,area)),
      btn('Завершить процессы Harbor',e=>changeWorkers('stop',e.currentTarget,area))),
      el('small','','Остановятся свободные процессы на подключённых ПК. Вход с телефона останется доступен.'))
    body.append(area)
    const updateArea=el('section','workers'),plan=el('small'),report=el('div','worker-report')
    const labels={pending:'В очереди',connecting:'Подключение…',waiting:'Проверка окна…',installing:'Установка…',
      installed:'Установлено',reload:'Проверка перед перезагрузкой…',reloading:'Перезагрузка окна…',updated:'Новое окно запущено',
      current:'Версия актуальна',dirty:'Сохраните файлы',busy:'Есть активные задачи',closed:'Нет ответа от окна VS Code',
      unavailable:'Нет связи',unsupported:'Обновите вручную через облачко',failed:'Обновление не удалось',changed:'Изменилась версия или профиль',
      network:'Проверьте доступ к GitHub',rate:'Лимит GitHub, попробуйте позже',invalid:'Выпуск не прошёл проверку',expired:'Время истекло',
      interrupted:'Обновление прервано',verify:'Проверяю запуск…',unconfirmed:'Нет подтверждения, проверьте окно',skipped:'Пропущено'}
    let order='',pending=false
    const updateButton=btn('Обновить плагин на всех доступных ПК и перезагрузить окна',()=>{
      if(pending||!order||!confirm('Обновить Codex Harbor по очереди?\n\n'+order+'\n\nНа каждом ПК перезагрузится окно VS Code. Сохраните работу. После обновления сервера заново откройте приложение.'))return
      void refreshUpdates('start')
    })
    updateButton.disabled=true
    updateButton.style.whiteSpace='normal'
    updateButton.style.height='auto'
    report.setAttribute('aria-live','polite')
    updateArea.append(updateButton,plan,report)
    body.append(updateArea)
    async function refreshUpdates(op){
      if(!active()||pending)return
      pending=true
      updateButton.disabled=true
      try{
        const data=await call('updates',{op},undefined,false)
        if(!active())return
        order=data.rows.map(r=>r.name).join(' → ')
        plan.textContent=order+(data.target?' · '+data.target:'')
        report.replaceChildren()
        if(data.error)report.append(el('div','',labels[data.error]||'Не удалось проверить выпуск'))
        for(const item of data.rows)if(item.state!=='ready')
          report.append(el('div','',item.name+' · '+(labels[item.state]||'Проверяю…')+(item.version?' · '+item.version:'')))
        if(data.running||data.rows.some(r=>r.state==='verify'))setTimeout(()=>refreshUpdates('status'),2500)
        else updateButton.disabled=!order
      }catch(e){
        if(!active())return
        report.textContent=op==='start'?e.message:'Сервер недоступен. После перезагрузки откройте приложение заново.'
        if(op==='start')setTimeout(()=>refreshUpdates('status'),5000)
      }finally{pending=false}
    }
    void refreshUpdates('status')
  }
  if(!mobile||device)body.append(row(btn('Рабочие места',places)))
  if(mobile)body.append(row(btn('Пока меня не было',()=>overview(slots[0],true)),btn('Вкладки VS Code',()=>overview(slots[0]))))
  if(mobile)phone.speechSettings(body)
  const details=new Map()
  for(const h of hosts){
    const line=el('div','row spread')
    const name=el('strong','indicator',h.name)
    name.dataset.status=h.online?'ready':'warn'
    const detail=el('small','',h.local?'Этот компьютер':'Handoff · SSH')
    const check=btn('Проверить',async()=>{
      check.disabled=true
      try{
        const r=await list(h.id,{force:true})
        name.dataset.status='ready'
        detail.textContent='Доступно чатов · '+r.data.length+(r.next?'+':'')
        slots.filter(s=>s.host===h.id&&!s.connected).forEach(resume)
      }catch(e){detail.textContent=e.message;name.dataset.status='warn'}
      check.disabled=false
    })
    line.append(name,detail,check)
      if(mobile){line.append(btn('Экран',()=>screenView(h)));details.set(h.id,detail)}
    body.append(line)
  }
  const theme=el('select')
  for(const [key,name] of [['system','Как в Windows'],['light','Светлая'],['dark','Тёмная']])theme.add(new Option(name,key))
  theme.value=get('theme','system')
  theme.onchange=()=>{save('theme',theme.value);document.documentElement.dataset.theme=theme.value}
  const notices=el('input')
  notices.type='checkbox'
  notices.checked=notifyOn
  notices.onchange=async()=>{
    notifyOn=!!(notices.checked&&window.Notification&&await Notification.requestPermission()==='granted')
    notices.checked=notifyOn
    save('notifications',notifyOn)
  }
  body.append(el('h3','','Оформление'),theme)
  if(!device)body.append(row(notices,'Уведомления о готовности и запросах Codex'))
  if(mobile)phone.settings({body,call,active,device})
  body.append(el('p','muted','Двойной щелчок по заголовку включает фокус. Esc возвращает раскладку. Alt + 1, 2, 3 выбирает карточку. Enter отправляет сообщение, Shift + Enter добавляет строку.'))
  if(mobile){
    body.append(el('p','muted','Задачи выполняются на выбранном ПК. Для связи оставь открытым окно Harbor, в котором выдано приглашение.'))
    body.append(btn(device?'Выйти и отозвать доверие':'Выйти на устройстве',async()=>{
      if(device&&!confirm('Отозвать эту привязку? Чтобы войти снова, понадобится новое приглашение.'))return
      try{await call('logout')}catch(e){toast(e.message);return}
      gate('Сеанс закрыт.')
      if(device){localStorage.removeItem('hd.slots.'+device);await phone.disconnect()}
      sessionStorage.removeItem('desk.session')
      for(const k of Object.keys(sessionStorage))if(k.startsWith('desk.draft.'))sessionStorage.removeItem(k)
      location.replace('/')
    }))
    const poll=async()=>{
      if(!active()||document.hidden)return
      try{
        const values=await call('desktops')
        for(const [id,detail] of details)if(values[id])detail.textContent=values[id]
      }catch{}
      if(active())setTimeout(poll,5000)
    }
    poll();return
  }
  body.append(el('p','muted','Чаты открываются для просмотра. Для продолжения Desk подключается к Codex на выбранном ПК с записью в рабочую папку и подтверждением действий. Если чат занят в VS Code, можно добавить сообщение в очередь.'))
  body.append(el('p','muted','Закрытие окна оставляет сервер на этом компьютере работающим. Для продолжения удалённых задач сохраняйте соединение с другими ПК.'))
  const status=el('p','error')
  body.append(btn('Завершить работу Desk',async()=>{
    if(!confirm('Закрыть локальный сервер Desk и его подключения?'))return
    try{await call('close');gate('Сервер остановлен. Для нового подключения откройте Codex Harbor.')}
    catch(e){if(active())status.textContent=e.message}
  }),status)
}
function wire(s){
  const {c,query}=s
  if(mobile){
    s.media=phone.media(s,()=>{draft(s);label(s)},toast)
    const tabs=btn('Вкладки',()=>overview(s),'ide-tabs')
    tabs.title='Вкладки VS Code и журнал событий'
    query('new-thread').before(tabs)
    if(device)window.harborCall.wire(s,{call,toast,review,visit,host:()=>showDevice(s.host)?.name})
  }
  query('hd-reload').onclick=()=>resume(s,true)
  for(const name of ['hd-usage','hd-model','hd-meter'])query(name).onclick=()=>columnDialog(s)
  query('thread-pick').onclick=()=>picker(s)
  query('new-thread').onclick=()=>picker(s,true)
  c.field.oninput=()=>{draft(s);label(s)}
  c.field.onkeydown=e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
      e.preventDefault()
      if(!e.repeat&&!query('hd-send').disabled)send(s)
    }
  }
  c.pin=true
  c.log.onscroll=()=>{
    if(c.node.hidden)return
    c.pin=isBottom(c.log)
    query('jump').hidden=c.pin
  }
  const resize=new ResizeObserver(()=>{
    if(c.node.hidden)return
    if(c.pin)c.log.scrollTop=c.log.scrollHeight
    query('jump').hidden=isBottom(c.log)
  })
  resize.observe(c.log)
  query('jump').onclick=()=>c.log.scrollTop=c.log.scrollHeight
  query('hd-send').onclick=()=>send(s)
  query('enqueue').onclick=()=>send(s,true)
  query('stop').onclick=async()=>{
    if(confirm('Остановить текущий ответ на '+chats[s.i].host+'?'))await perform(s,'interrupt')
  }
}
async function init(){
  document.documentElement.dataset.theme=get('theme','system')
  const grant=location.hash.slice(1)
  let selected
  const slot=/^slot-[0-2]$/.test(grant)?Number(grant.at(-1)):null
  if(grant)history.replaceState(null,'','/')
  const event=/^event-([a-f0-9]{32})$/.exec(grant)?.[1]
  const shortcut=window.harborShortcuts?.parse(grant)
  if(grant&&slot===null&&!event&&!shortcut){
    if(location.protocol==='https:')$('#gate p').textContent='Подключаюсь. Если Harbor запросит подтверждение, сверь имя устройства на основном ПК.'
    const info=await call('unlock',{grant})
    setSession(info)
    selected=info.selected
  }
  if(!session&&location.protocol==='https:')await renew()
  if(!session){gate(location.protocol==='https:'?'Подключи телефон через QR-код в Codex Harbor на компьютере.':'Откройте Codex Harbor в VS Code на этом ПК. Он создаст защищённое подключение.');return}
  const info=await call('bootstrap')
  hosts=info.hosts
  mobile=!!info.mobile
  device=info.device||''
  workerControls=!!(mobile&&device&&info.workers)
  if(mobile)phone.start(device,focus,openEvent,{get,save,toast,preferences})
  if(info.paused){
    pauseWorkers()
    await new Promise(resolve=>{afterStart=resolve})
  }
  $('#gate').hidden=true
  $('#handoff-desk').hidden=false
  $('#settings').onclick=$('#devices').onclick=preferences
  deviceStatus()
  const pins=get(device?'slots.'+device:'slots',info.slots||[])
  const sorted=hosts.slice().sort((a,b)=>Number(b.local)-Number(a.local))
  const first=selected?.id?sorted.findIndex(h=>h.id===selected.host):-1
  if(first>=0&&first<slots.length)pins[first]=selected
  slots.forEach((s,i)=>{
    wire(s)
    const pin=pins[i]
    const known=pin?.id&&showDevice(pin.host)
    connect(s,known||sorted[i],known?pin:null)
  })
  if(device&&window.harborShortcuts){
    const trigger=btn('Оркестратор',()=>openOffice(),'of-launch')
    trigger.title='Открыть оркестратор'
    trigger.setAttribute('aria-label',trigger.title)
    $('#settings').before(trigger)
    shortcuts=window.harborShortcuts.setup({get,save,device,dialog,modal,body,slots,el,row,btn,toast,call,showTarget,office:openOffice})
  }
  if(shortcut&&shortcuts)void shortcuts.launch(shortcut)
  else if(event)void openEvent(event)
  else if(slot!==null)focus(slot)
  else if(first>=0&&first<slots.length)requestAnimationFrame(()=>visit(first))
  activity()
}
init().catch(error=>{if(!stopped)gate(error.message)})
if(location.protocol==='https:'){
  const retry=btn('Подключиться снова',()=>location.reload(),'retry')
  const manual=el('details'),input=el('input')
  retry.hidden=manual.hidden=true
  input.type='password';input.autocomplete='off';input.spellcheck=false
  input.placeholder='Вставь ссылку-приглашение'
  input.setAttribute('aria-label',input.placeholder)
  const connect=btn('Подключить это приложение',async()=>{
    let url
    try{url=new URL(input.value.trim())}catch{}
    input.value=''
    if(url?.origin!==location.origin||url.pathname!=='/'||!/^#[a-f0-9]{64}$/.test(url.hash)){
      $('#gate p').textContent='Нужна новая ссылка-приглашение с этого же компьютера.'
      return
    }
    connect.disabled=true
    $('#gate p').textContent='Подтверди имя устройства на основном ПК.'
    try{
      setSession(await call('unlock',{grant:url.hash.slice(1)}))
      location.replace('/')
    }catch(e){$('#gate p').textContent=e.message;connect.disabled=false}
  },'retry')
  manual.append(el('summary','','Установленное приложение просит войти?'),
    el('div','','В меню телефона на основном ПК скопируй приглашение для другого ПК и вставь сюда в течение минуты.'),input,connect)
  $('#gate').append(retry,manual)
  let lastWake=0
  function wake(){
    if(stopped||!mobile||document.hidden||Date.now()-lastWake<700)return
    lastWake=Date.now()
    for(const s of slots)if(s.id&&!s.busy)resume(s)
  }
  document.addEventListener('visibilitychange',()=>document.hidden?phone.silence():wake())
  window.addEventListener('pageshow',event=>{if(event.persisted)wake()})
  window.addEventListener('online',wake)
}
})()
