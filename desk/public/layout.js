
(() => {
  'use strict'
  const root=document.getElementById('handoff-desk')
  const $=sel=>root.querySelector(sel)
  const el=name=>$('.hd-'+name)
  const action=name=>$('[data-action="'+name+'"]')
  const board=el('board'), area=el('viewport'), shell=el('window')
  const shapes={
    refresh:'M20 5v6h-6M4 19v-6h6M5 9a7.5 7.5 0 0 1 13-3l2 5M4 13l2 5a7.5 7.5 0 0 0 13-3',
    stop:'M6 6h12v12H6z',
    down:'M6 9l6 6 6-6',
    cog:'M3 8h6 M15 8h6 M3 16h10 M19 16h2 M15 8A3 3 0 1 1 9 8a3 3 0 1 1 6 0 M19 16a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
    split:'M3 4h18v16H3z M15 4v16 M15 12h6',
    columns:'M3 4h18v16H3z M9 4v16 M15 4v16',
    focus:'M3 9V4h5 M16 4h5v5 M21 15v5h-5 M8 20H3v-5',
    shrink:'M8 3v5H3 M16 3v5h5 M16 21v-5h5 M8 21v-5H3',
    back:'M20 12H4 M10 6l-6 6 6 6',
    adjust:'M3 7h3m5 0h10M3 17h10m5 0h3 M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
    magnet:'M4 3v10a8 8 0 0 0 16 0V3h-5v10a3 3 0 0 1-6 0V3z M4 8h5 M15 8h5',
    grip:'M9 5h.2M15 5h.2M9 12h.2M15 12h.2M9 19h.2M15 19h.2',
    undo:'M9 4 3 10l6 6M4 10h10q7 0 7 9',
    redo:'M15 4l6 6-6 6M20 10H10q-7 0-7 9',
    reset:'M4 3v6h6M4 9a9 9 0 1 1 0 7',
    check:'M5 12l5 5L20 6',
    promote:'M19 5 5 19 M5 10v9h9',
    pc:'M3 4h18v12H3z M12 16v4 M8 20h8',
    laptop:'M5 5h14v11H5z M3 19h18',
    enter:'M12 19V5 M5 12l7-7 7 7',
    terminal:'M3 5h18v14H3z M7 9l3 3-3 3 M13 15h4',
    mark:'M8 5l-6 7 6 7M16 5l6 7-6 7M14 4l-4 16',
    minus:'M5 12h14', plus:'M5 12h14 M12 5v14',
    working:'M20 12a8 8 0 1 1-8-8 M16 5l.5.3 M19 8l.3.5',
    wait:'M21 11a8 8 0 0 1-8 8H8l-5 2 1.4-5.3A9 9 0 1 1 21 11z M12 7v5 M12 15v.1',
    done:'M4 12l5 5L20 6',to:'M3 12h17M15 7l5 5-5 5'
  }
  function icon(key,size=16) {
    return '<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(key==='grip'?3.3:1.8)+'" stroke-linecap="round" stroke-linejoin="round"><path d="'+shapes[key]+'"></path></svg>'
  }
  root.querySelectorAll('[data-icon]').forEach(n=>n.innerHTML=icon(n.dataset.icon))
  const chats=Array.from({length:3},(_,i)=>({host:'ПК '+(i+1),subject:'Подключение…',state:'working',label:'Подключение'}))
  function safe(value){
    const span=document.createElement('span')
    span.textContent=value
    return span.innerHTML
  }
  const layoutKey='handoff.layout.1'
  const ids=chats.map((_,i)=>i), full=[0,0,1,1]
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n))
  const copy=boxes=>boxes.map(b=>b&&b.slice())
  const same=(a,b)=>Math.abs(a-b)<0.00001
  const hits=(a,b,axis)=>Math.min(a[axis+2],b[axis+2])-Math.max(a[axis],b[axis])>0.00001
  const overlap=(a,b)=>hits(a,b,0)&&hits(a,b,1)
  const inside=(b,x,y)=>b&&x>=b[0]&&x<=b[2]&&y>=b[1]&&y<=b[3]
  function preset(view,main=2) {
    if(view==='columns')return ids.map(i=>[i/3,0,(i+1)/3,1])
    const [upper,lower]=[1,2,0].filter(i=>i!==main)
    const result=[]
    result[main]=[0,0,2/3,1]
    result[upper]=[2/3,0,1,.5]
    result[lower]=[2/3,.5,1,1]
    return result
  }
  function valid(boxes) {
    return Array.isArray(boxes)&&boxes.length===3&&boxes.every((r,i)=>
      Array.isArray(r)&&r.length===4&&r.every(v=>Number.isFinite(v)&&v>=-0.00001&&v<=1.00001)
      &&r[2]-r[0]>.001&&r[3]-r[1]>.001&&boxes.slice(0,i).every(b=>!overlap(b,r)))
  }
  const empty=view=>({boxes:preset(view),hidden:[],split:.5})
  let layouts={desk:empty('desk'),columns:empty('columns')}
  let view='columns',zoom=false,active=2,magnet=true,edit=null,drag=null
  let dims=[1,1],minSize=[.3,.3],gap=12,shown=[],mobileStack=false
  const current=()=>layouts[view]
  const visible=()=>zoom?[active]:ids.filter(i=>edit||!current().hidden.includes(i))
  const title=view=>view==='columns'?'Колонки':'Панели'
  const notify=s=>el('live').textContent=s
  const snapshot=()=>({version:2,layouts,view,zoom,active,magnet})
  function remember(){
    if(!edit)try{localStorage.setItem(layoutKey,JSON.stringify(snapshot()))}catch{}
  }
  function restore(p) {
    if(!p)return
    if(p.version!==2)return
    for(const mode of ['desk','columns']){
      const saved=p.layouts?.[mode]
      if(!valid(saved?.boxes))continue
      layouts[mode]={boxes:copy(saved.boxes),hidden:ids.filter(i=>Array.isArray(saved.hidden)&&saved.hidden.includes(i)).slice(0,2),
        split:Number.isFinite(saved.split)?clamp(saved.split,.01,.99):.5}
    }
    view=p.view==='columns'?'columns':'desk'
    zoom=!!p.zoom
    active=ids.includes(p.active)?p.active:2
    if(!zoom && !visible().includes(active))active=visible()[0]
    magnet=p.magnet!==false
  }
  // An edge belongs to both adjacent cards. Store it once as a fraction of
  // the board, then fit small windows without rewriting the saved layout.
  function fitted(boxes) {
    const result=copy(boxes)
    for(const a of [0,1]){
      const points=[...new Set([0,1,...boxes.flatMap(b=>[b[a],b[a+2]])])].sort((x,y)=>x-y)
      const tail=new Map(),placed=new Map()
      let need=0,last=0
      for(const x of points.slice().reverse()){
        for(const b of boxes)if(b[a]===x)need=Math.max(need,tail.get(b[a+2])+minSize[a])
        tail.set(x,need)
      }
      for(const x of points){
        for(const b of boxes)if(b[a+2]===x)last=Math.max(last,placed.get(b[a])+minSize[a])
        last=clamp(x,last,1-tail.get(x))
        placed.set(x,last)
      }
      result.forEach(b=>{b[a]=placed.get(b[a]);b[a+2]=placed.get(b[a+2])})
    }
    return result
  }
  const byPosition=(a,b)=>current().boxes[a][0]-current().boxes[b][0]||current().boxes[a][1]-current().boxes[b][1]
  function mainIndex(){
    const boxes=current().boxes, size=b=>(b[2]-b[0])*(b[3]-b[1])
    return visible().sort((i,j)=>size(boxes[j])-size(boxes[i])||byPosition(i,j))[0]
  }
  function layout() {
    const list=visible().sort(byPosition)
    const boxes=ids.map(()=>null)
    if(list.length===1){boxes[list[0]]=full;return boxes}
    if(mobileStack){
      const lead=mainIndex()
      const small=list.filter(i=>i!==lead)
      const step=small.length===2 ? .26 : .4
      boxes[lead]=[0,0,1,1-small.length*step]
      small.forEach((id,j)=>boxes[id]=[0,1-(small.length-j)*step,1,1-(small.length-j-1)*step])
      return boxes
    }
    if(edit)return fitted(edit.boxes)
    if(list.length===3)return fitted(current().boxes)
    const x=clamp(current().split,minSize[0],1-minSize[0])
    boxes[list[0]]=[0,0,x,1]
    boxes[list[1]]=[x,0,1,1]
    return boxes
  }
  function measure() {
    gap=parseFloat(getComputedStyle(root).getPropertyValue('--gap-hd'))
    const n=visible().length,w=area.clientWidth
    mobileStack=!edit&&view==='desk'&&n>1&&w<560
    let floor=n===1||mobileStack?0:(edit?680:view==='columns'?n*(w<560?clamp(w*.84,234,306):224):550)
    if(view==='desk'&&!edit&&!mobileStack&&n===3&&current().boxes.every(b=>b[3]-b[1]>.8))floor=710
    area.classList.toggle('hd-swipe',!edit&&floor>w)
    board.style.minWidth=floor+'px'
    board.style.minHeight=(mobileStack?(n===3?880:680):n>1?435:310)+'px'
    dims=[board.clientWidth+gap,board.clientHeight+gap]
    minSize=[Math.min(1/3,(dims[0]<925?224:255)/dims[0]),Math.min(1/3,196/dims[1])]
  }
  function place(node,box){
    const l=Math.round(box[0]*dims[0]),t=Math.round(box[1]*dims[1])
    const w=Math.round(box[2]*dims[0])-l-gap,h=Math.round(box[3]*dims[1])-t-gap
    Object.assign(node.style,{left:l+'px',top:t+'px',width:w+'px',height:h+'px'})
  }
  function status(i){
    const state=chats[i].state
    return '<span class="hd-status" style="--status-hd:var(--'+state+'-hd)">'+icon(state,14)+safe(chats[i].label)+'</span>'
  }
  function device(i){return icon(i===0?'laptop':'pc',17)+safe(chats[i].host)}
  function key(i){return '<kbd>Alt + '+(i+1)+'</kbd>'}
  function createCard(chat,i){
    const node=document.createElement('section')
    node.className='hd-card'
    node.dataset.host=chat.host
    node.dataset.id=i
    node.setAttribute('aria-label',chat.host+' · '+chat.subject)
    node.innerHTML='<div class="hd-title"><span class="hd-grip" data-tooltip="Перетащите на другую карточку">'+icon('grip',15)+'</span>'+
      '<button class="hd-device" type="button">'+device(i)+'</button>'+key(i)+status(i)+
      '<button type="button" class="hd-hide" data-tooltip="Свернуть" aria-label="Свернуть '+chat.host+'">'+icon('minus')+'</button>'+
      '<button type="button" class="hd-zoom"></button></div>'+
      '<div class="hd-content"><div class="thread-line"><button class="thread-pick" type="button" title="Открыть список чатов">'+
      '<span class="hd-subject">Выбрать чат</span>'+icon('down')+'</button>'+
      '<button class="new-thread" type="button" title="Начать чат в проекте" aria-label="Создать чат">'+icon('plus',17)+'</button></div>'+
      '<div class="hd-dialog" role="log" aria-live="off"><div class="placeholder">Загружаю список чатов…</div></div>'+
      '<button class="jump" type="button" hidden>К последним '+icon('down')+'</button>'+
      '<div class="hd-bottom"><div class="action-hint" hidden></div><div class="notice" hidden></div>'+
      '<div class="hd-compose"><textarea rows="1" autocomplete="off" disabled placeholder="Подключение…" maxlength="24000"></textarea>'+
      '<button class="stop" type="button" title="Остановить ответ" aria-label="Остановить ответ" hidden>'+icon('stop')+'</button>'+
      '<button class="hd-send" type="button" disabled title="Отправить">'+icon('enter',18)+'</button></div>'+
      '<div class="hd-address"><button type="button" class="hd-usage" title="Профиль и лимиты"></button>'+
      '<button type="button" class="hd-reload" title="Обновить переписку" aria-label="Обновить переписку">'+icon('refresh',16)+'</button>'+
      '<button type="button" class="hd-model" title="Модель и усилие"></button><button type="button" class="hd-meter" title="Использование контекста"></button>'+
      '<button class="enqueue" disabled type="button" title="Добавить в очередь Codex">В очередь</button></div></div></div>'
    const get=cls=>node.querySelector('.hd-'+cls)
    const field=get('compose').querySelector('textarea'),send=get('send'),log=get('dialog')
    const card={node,field,log,header:get('title'),content:get('content'),hide:get('hide'),zoom:get('zoom'),host:get('device'),edges:[],positions:{}}
    field.onfocus=()=>activate(i)
    card.zoom.onclick=()=>openFocus(i)
    card.hide.onclick=()=>minimize(i)
    card.host.onclick=event=>{
      if(event.detail>1)return
      if(zoom){openFocus(i);return}
      if(view==='desk'&&mainIndex()!==i)exchange(i,mainIndex())
      else openFocus(i)
    }
    card.header.ondblclick=e=>{if(!e.target.closest('button')&&!edit)openFocus(i)}
    for(const side of ['n','e','s','w','ne','nw','se','sw']){
      const edge=document.createElement('span')
      edge.className='hd-edge'+(side.length===2?' hd-corner':'')
      edge.dataset.side=side
      edge.setAttribute('aria-hidden','true')
      card.edges.push(edge)
      node.append(edge)
    }
    board.append(node)
    return card
  }
  const cards=chats.map(createCard)
  let scrollKey='', lastActive=active
  function saveScroll(){
    if(!scrollKey||scrollKey==='edit')return
    cards.forEach(c=>{
      if(!c.node.hidden){
        const log=c.log,offset=log.scrollTop
        const pinned=log.scrollHeight-log.clientHeight-offset<24
        const top=log.getBoundingClientRect().top
        const item=!pinned&&Array.from(log.children).find(n=>n.dataset.message&&n.getBoundingClientRect().bottom>top)
        const pos=item?{id:item.dataset.message,delta:top-item.getBoundingClientRect().top,offset}:null
        c.positions[scrollKey]=pinned?'end':pos
        c.positions.last=c.positions[scrollKey]
      }
    })
  }
  function restoreScroll(){
    cards.forEach(c=>{
      if(c.node.hidden)return
      const pos=c.positions[scrollKey]??c.positions.last
      c.pin=!pos||pos==='end'
      if(c.pin)c.log.scrollTop=c.log.scrollHeight
      else{
        const item=Array.from(c.log.children).find(n=>n.dataset.message===pos.id)
        c.log.scrollTop=item?c.log.scrollTop+item.getBoundingClientRect().top-c.log.getBoundingClientRect().top+pos.delta:pos.offset
      }
    })
  }
  function activate(i,save=true){
    if(zoom&&i!==active)return
    const changed=active!==i
    const switched=!cards[i].node.classList.contains('hd-active')
    active=i
    cards.forEach((card,j)=>card.node.classList.toggle('hd-active',j===i))
    if(switched)root.dispatchEvent(new CustomEvent('hd-active',{detail:i}))
    if(save&&changed)remember()
  }
  function reveal(i){
    const c=cards[i].node
    if(area.scrollWidth>area.clientWidth){
      if(c.offsetLeft<area.scrollLeft)area.scrollLeft=c.offsetLeft
      else if(c.offsetLeft+c.offsetWidth>area.scrollLeft+area.clientWidth)area.scrollLeft=c.offsetLeft+c.offsetWidth-area.clientWidth
    }
    if(mobileStack||area.scrollHeight>area.clientHeight)area.scrollTop=c.offsetTop
  }
  function commit(message){
    render()
    remember()
    if(message)notify(message)
  }
  function openFocus(i){
    if(edit||drag)return
    if(!zoom){
      lastActive=active
      zoom=true
      active=i
    }else if(active!==i){
      active=i
    }else{
      zoom=false
      if(!visible().includes(active))active=visible().includes(lastActive)?lastActive:visible()[0]
    }
    commit(zoom?'В фокусе '+chats[i].host:'Восстановлен вид «'+title(view)+'»')
    reveal(active)
  }
  function changeView(next){
    if(edit||drag)return
    if(next==='focus'){openFocus(active);return}
    view=next
    zoom=false
    if(!visible().includes(active))active=visible()[0]
    commit(title(view))
    reveal(active)
  }
  function minimize(i){
    if(visible().length<2||edit||zoom)return
    current().hidden.push(i)
    current().split=.5
    if(active===i)active=mainIndex()
    commit('Свёрнут чат '+chats[i].host)
  }
  function visit(i,keyboard=false){
    if(edit||drag)return
    if(zoom&&i!==active)openFocus(i)
    else if(!zoom&&current().hidden.includes(i)){
      current().hidden=current().hidden.filter(id=>id!==i)
      active=i
      commit('Развёрнут чат '+chats[i].host)
    }else activate(i)
    reveal(i)
    if(keyboard)cards[i].field.focus({preventScroll:true})
  }
  function exchange(a,b){
    const boxes=current().boxes
    ;[boxes[a],boxes[b]]=[boxes[b],boxes[a]]
    active=a
    commit('Карточки поменялись местами')
  }
  function updateTools(){
    action('undo').disabled=!edit?.past.length
    action('redo').disabled=!edit?.future.length
    action('snap').setAttribute('aria-pressed',String(magnet))
  }
  function render(){
    saveScroll()
    scrollKey=edit?'edit':zoom?'focus':view+':'+current().hidden.slice().sort().join('')
    shell.classList.toggle('hd-edit',!!edit)
    el('modes').hidden=el('actions').hidden=!!edit
    el('editbar').hidden=el('help').hidden=!edit
    action('edit').hidden=zoom
    action('back').hidden=!zoom
    el('return').textContent=view==='columns'?'К колонкам':'К панелям'
    el('help').querySelector('strong').textContent='Редактор · '+title(view)
    root.querySelectorAll('[data-mode]').forEach(n=>n.setAttribute('aria-pressed',String(n.dataset.mode===(zoom?'focus':view))))
    updateTools()
    const list=visible()
    const strip=el('strip')
    strip.replaceChildren()
    strip.hidden=list.length===3
    for(const i of ids.filter(i=>!list.includes(i))){
      const btn=document.createElement('button')
      btn.type='button'
      btn.className='hd-chip'
      btn.dataset.host=chats[i].host
      btn.dataset.id=i
      btn.setAttribute('aria-label',(zoom?'Фокус · ':'Развернуть · ')+chats[i].host)
      btn.innerHTML=device(i)+key(i)+'<span class="hd-short">'+safe(chats[i].subject)+'</span>'+status(i)+icon(zoom?'focus':'plus',14)
      btn.onclick=()=>visit(i)
      strip.append(btn)
    }
    const lead=mainIndex()
    cards.forEach((c,i)=>{
      const promote=!zoom&&view==='desk'&&i!==lead&&list.length===3
      c.node.hidden=!list.includes(i)
      c.header.inert=c.content.inert=!!edit
      c.hide.hidden=!!edit||list.length<2
      c.zoom.hidden=!!edit
      c.zoom.innerHTML=icon(zoom?'shrink':'focus')
      c.zoom.title=zoom?'Назад · Esc':'Фокус'
      c.zoom.setAttribute('aria-label',zoom?'Выйти из фокуса':'Фокус · '+chats[i].host)
      c.host.innerHTML=device(i)+(promote?'<span class="hd-promote">'+icon('promote',14)+'</span>':'')
      c.host.title=promote?'Сделать основной':c.zoom.title
      c.header.querySelector('.hd-grip').hidden=list.length<2
      c.edges.forEach(edge=>edge.hidden=!edit)
    })
    activate(active,false)
    reflow()
    restoreScroll()
    if(area.scrollWidth>area.clientWidth)reveal(active)
  }
  function paint(boxes){
    shown=boxes
    boxes.forEach((b,i)=>{
      if(!b)return
      cards[i].node.classList.toggle('hd-compact',!zoom&&view==='desk'&&b[3]-b[1]<.72)
      place(cards[i].node,b)
    })
  }
  function reflow(){
    measure()
    paint(layout())
    dividers()
  }
  function startEdit(){
    if(zoom||edit||drag)return
    edit={boxes:copy(current().boxes),past:[],future:[],active,magnet}
    commit('Редактор раскладки')
  }
  function endEdit(save){
    if(!edit||drag)return
    if(save){
      current().boxes=copy(edit.boxes)
      current().hidden=[]
    }else {
      active=edit.active
      magnet=edit.magnet
    }
    edit=null
    commit(save?'Раскладка сохранена':'Изменения отменены')
    reveal(active)
  }
  function updateLayout(boxes){
    if(edit){
      if(valid(boxes)&&JSON.stringify(boxes)!==JSON.stringify(edit.boxes)){
        edit.past.push(copy(edit.boxes))
        if(edit.past.length>60)edit.past.shift()
        edit.future=[]
        edit.boxes=copy(boxes)
      }
      updateTools()
    }else if(visible().length===2){
      current().split=boxes.find(b=>b&&same(b[0],0))[2]
    }else if(valid(boxes))current().boxes=copy(boxes)
    reflow()
    remember()
  }
  function historyStep(redo){
    if(!edit||drag)return
    const [from,to]=redo?[edit.future,edit.past]:[edit.past,edit.future]
    if(!from.length)return
    to.push(edit.boxes)
    edit.boxes=from.pop()
    updateTools()
    reflow()
  }
  const ops={edit:startEdit,cancel:()=>endEdit(false),save:()=>endEdit(true),back:()=>openFocus(active),
    undo:()=>historyStep(false),redo:()=>historyStep(true),reset:()=>updateLayout(preset(view)),
    snap:()=>{magnet=!magnet;updateTools()}}
  root.querySelectorAll('[data-action]').forEach(btn=>btn.onclick=()=>{if(!drag)ops[btn.dataset.action]()})
  root.querySelectorAll('[data-mode]').forEach(btn=>btn.onclick=()=>changeView(btn.dataset.mode))

  // Shared splitters link every edge on a seam, including a T junction.
  let seams=[]
  function dividers(){
    seams=[]
    el('lines').replaceChildren()
    if(zoom||mobileStack)return
    const list=visible()
    for(const a of [0,1]){
      const other=1-a
      for(const i of list)for(const j of list){
        const b=shown[i],q=shown[j],pos=b[a+2]
        if(i===j||!same(pos,q[a])||!hits(b,q,other))continue
        let seam=seams.find(s=>s.a===a&&same(s.pos,pos))
        if(!seam){
          seam={a,pos,start:1,end:0,edges:new Map()}
          seams.push(seam)
        }
        seam.edges.set(i,a+2)
        seam.edges.set(j,a)
        seam.start=Math.min(seam.start,Math.max(b[other],q[other]))
        seam.end=Math.max(seam.end,Math.min(b[other+2],q[other+2]))
      }
    }
    seams.forEach((s,index)=>{
      const handle=document.createElement('button')
      handle.type='button'
      handle.className='hd-divider'
      handle.dataset.axis=s.a
      handle.dataset.seam=index
      const names=Array.from(s.edges.keys()).map(i=>chats[i].host).join(' · ')
      handle.setAttribute('aria-label',(s.a?'Высота':'Ширина')+' · '+names)
      handle.title='Перетащите границу · двойной щелчок для выравнивания'
      handle.onkeydown=e=>{
        const dir=({ArrowLeft:-1,ArrowRight:1,ArrowDown:1,ArrowUp:-1})[e.key]
        if(!dir||drag||!!s.a!==['ArrowDown','ArrowUp'].includes(e.key))return
        e.preventDefault()
        updateLayout(splitAt(shown,s,s.pos+dir*(e.shiftKey?32:8)/dims[s.a],false))
        const next=seams.find(x=>x.a===s.a&&Array.from(s.edges.keys()).every(i=>x.edges.has(i)))
        next?.handle.focus({preventScroll:true})
      }
      handle.ondblclick=()=>{
        const lo=Math.min(...Array.from(s.edges.keys(),i=>shown[i][s.a]))
        const hi=Math.max(...Array.from(s.edges.keys(),i=>shown[i][s.a+2]))
        updateLayout(splitAt(shown,s,(lo+hi)/2,false))
      }
      s.handle=handle
      moveDivider(s,s.pos)
      el('lines').append(handle)
    })
  }
  function moveDivider(s,p){
    const a=s.a,v=dims[1-a]
    const style=s.handle.style
    style[a?'top':'left']=(Math.round(p*dims[a])-gap)+'px'
    style[a?'left':'top']=Math.round(s.start*v)+'px'
    style[a?'width':'height']=(Math.round(s.end*v)-Math.round(s.start*v)-gap)+'px'
  }
  function axisBounds(boxes,i,edge){
    const a=edge%2,b=boxes[i],end=edge>1
    let lo=end?b[a]+minSize[a]:0,hi=end?1:b[a+2]-minSize[a]
    boxes.forEach((q,j)=>{
      if(!q||i===j||!hits(q,b,1-a))return
      if(end&&q[a]>=b[edge]-.00001)hi=Math.min(hi,q[a])
      if(!end&&q[a+2]<=b[edge]+.00001)lo=Math.max(lo,q[a+2])
    })
    return [lo,hi]
  }
  function splitAt(boxes,seam,next,snap){
    const {a,edges}=seam
    let lo=0,hi=1
    for(const [i,edge] of edges){
      const neighbors=boxes.map((b,k)=>k===i||!edges.has(k)?b:null)
      const [l,h]=axisBounds(neighbors,i,edge)
      lo=Math.max(lo,l)
      hi=Math.min(hi,h)
    }
    const result=copy(boxes)
    const p=stick(next,[0],a,lo,hi,targets(boxes,a,edges),snap)
    for(const [i,edge] of edges)result[i][edge]=p
    moveDivider(seam,p)
    return result
  }
  function targets(boxes,a,skip){
    const marks=[0,1]
    boxes.forEach((b,j)=>{if(b&&!skip.has(j))marks.push(b[a],b[a+2])})
    marks.push(.5,1/3,2/3)
    return marks
  }
  function stick(value,offsets,a,lo,hi,marks,snap){
    const v=clamp(value,lo,hi)
    if(!snap||hi<lo)return v
    let best=12/dims[a],target=null,out=v
    for(const offset of offsets)for(const edge of marks){
      const x=edge-offset,d=Math.abs(x-v)
      if(x>=lo-.000001&&x<=hi+.000001&&d<best){out=x;best=d;target=edge}
    }
    if(target!==null){
      const guide=el(a?'gy':'gx')
      guide.hidden=false
      guide.style[a?'top':'left']=clamp(Math.round(target*dims[a]-gap/2),1,dims[a]-gap-2)+'px'
    }
    return clamp(out,lo,hi)
  }
  function clearHints(){
    for(const name of ['gx','gy','preview','metric'])el(name).hidden=true
  }
  function sizeBadge(b){
    const badge=el('metric')
    badge.textContent=Math.round((b[2]-b[0])*dims[0]-gap)+' × '+Math.round((b[3]-b[1])*dims[1]-gap)
    badge.style.left=Math.round((b[0]+b[2])*dims[0]/2-gap/2)+'px'
    badge.style.top=Math.round((b[1]+b[3])*dims[1]/2-gap/2)+'px'
    badge.style.transform='translate(-50%, -50%)'
    badge.hidden=false
  }
  function hint(b,text){
    const node=el('preview')
    place(node,b)
    node.firstElementChild.textContent=text
    node.hidden=false
  }
  function changeSize(d,delta,snap){
    const boxes=copy(d.original)
    const b=boxes[d.id],skip=new Set([d.id])
    const sides=Array.from(d.side,c=>'wnes'.indexOf(c))
    // Pulling towards the interior detaches this card. Pushing against
    // a neighbour moves the joined border, preserving its other edges.
    if(sides.length===1){
      const edge=sides[0],a=edge%2
      const joined=seams.find(s=>s.edges.get(d.id)===edge)
      if(joined&&delta[a]*(edge<2?-1:1)>0){
        const linked=splitAt(d.original,joined,joined.pos+delta[a],snap)
        sizeBadge(linked[d.id])
        return linked
      }
    }
    // Shrink first so an edge that has been freed can extend on the other axis.
    sides.sort((u,v)=>delta[u%2]*(u<2?-1:1)-delta[v%2]*(v<2?-1:1))
    for(const edge of sides){
      const a=edge%2,[lo,hi]=axisBounds(boxes,d.id,edge)
      b[edge]=stick(d.original[d.id][edge]+delta[a],[0],a,lo,hi,targets(boxes,a,skip),snap)
    }
    sizeBadge(b)
    return boxes
  }
  // Drop over the middle to swap. At the edge of a large card offer an
  // adjacent split, previewing the exact destination before committing it.
  function dropTarget(d,target,p,snap){
    const b=d.original[target],proposal=copy(d.original)
    const sideDistances=[p[0]-b[0],p[1]-b[1],b[2]-p[0],b[3]-p[1]].map((n,k)=>n*dims[k%2])
    const edge=sideDistances.indexOf(Math.min(...sideDistances)),a=edge%2
    const length=b[a+2]-b[a]
    if(edit&&snap&&length>=2*minSize[a]&&sideDistances[edge]<Math.min(64,.2*length*dims[a])){
      const mid=b[a]+length/2
      proposal[d.id]=b.slice()
      proposal[d.id][edge<2?a+2:a]=mid
      proposal[target][edge]=mid
      hint(proposal[d.id],['Слева от ','Над ','Справа от ','Под '][edge]+chats[target].host)
    }else{
      proposal[d.id]=b.slice()
      proposal[target]=d.original[d.id].slice()
      hint(b,'Поменять с '+chats[target].host)
    }
    return proposal
  }
  function moveCard(d,delta,p,snap){
    const id=d.id,b=d.original[id],moved=b.slice(),skip=new Set([id])
    for(const a of [0,1]){
      const size=b[a+2]-b[a]
      const x=stick(b[a]+delta[a],[0,size],a,0,1-size,targets(d.original,a,skip),edit&&snap)
      moved[a]=x
      moved[a+2]=x+size
    }
    place(cards[id].node,moved)
    const others=ids.filter(i=>i!==id&&d.original[i])
    if(edit&&!others.some(i=>overlap(moved,d.original[i]))){
      const proposal=copy(d.original)
      proposal[id]=moved
      return proposal
    }
    clearHints()
    const target=others.find(i=>inside(d.original[i],...p))
    if(target!==undefined)return dropTarget(d,target,p,snap)
    hint(b,'Вернуть на место')
    return d.original
  }
  function begin(e){
    if(drag||zoom||e.button!==0||!e.isPrimary)return
    const handle=e.target.closest('.hd-divider')
    const panel=e.target.closest('.hd-card')
    if(!panel&&!handle)return
    if(edit&&panel&&e.pointerType==='touch'&&!e.target.closest('.hd-title,.hd-edge'))return
    const id=panel?Number(panel.dataset.id):null
    if(panel&&!edit)activate(id)
    if(!edit&&!handle&&(!e.target.closest('.hd-title')||e.target.closest('button')||visible().length<2))return
    const side=e.target.dataset.side
    const seam=handle&&seams[Number(handle.dataset.seam)]
    const kind=seam?'seam':side?'resize':'move'
    const cursor=kind==='move'?'grabbing':getComputedStyle(handle||e.target).cursor
    if(edit&&panel)activate(id,false)
    drag={id,kind,side,seam,cursor,pointer:e.pointerId,x:e.clientX,y:e.clientY,
      left:area.scrollLeft,top:area.scrollTop,original:copy(shown),moved:false,
      source:handle||panel,proposal:null}
    if(handle||edit)e.preventDefault()
    // Capture on the original title instead of rebuilding cards during a drag.
    drag.anchor=handle||e.target.closest('.hd-edge,.hd-title')||panel
    drag.anchor.setPointerCapture(e.pointerId)
  }
  function move(e){
    const d=drag
    if(!d||e.pointerId!==d.pointer)return
    const dx=e.clientX-d.x+area.scrollLeft-d.left,dy=e.clientY-d.y+area.scrollTop-d.top
    if(!d.moved&&Math.hypot(dx,dy)<4)return
    if(!d.moved){
      d.moved=true
      shell.classList.add('hd-drag')
      shell.style.setProperty('--cursor-hd',d.cursor)
      if(d.kind==='seam')d.source.classList.add('hd-sizing')
      else el('lines').hidden=true
      if(d.kind==='move')d.source.classList.add('hd-moving')
    }
    clearHints()
    const delta=[dx/dims[0],dy/dims[1]],snap=magnet&&!e.altKey
    if(d.kind==='seam'){
      const s=d.seam
      d.proposal=splitAt(d.original,s,s.pos+delta[s.a],snap)
      paint(d.proposal)
      if(edit)sizeBadge(d.proposal[s.edges.keys().next().value])
    }else if(d.kind==='resize'){
      d.proposal=changeSize(d,delta,snap)
      paint(d.proposal)
    }else{
      const r=board.getBoundingClientRect()
      const p=[(e.clientX-r.left)/dims[0],(e.clientY-r.top)/dims[1]]
      d.proposal=moveCard(d,delta,p,snap)
    }
  }
  function end(e,cancel=false){
    const d=drag
    if(!d||(e&&e.pointerId!==d.pointer))return
    if(e&&!cancel&&d.moved)move(e)
    drag=null
    if(d.anchor.hasPointerCapture(d.pointer))d.anchor.releasePointerCapture(d.pointer)
    if(!d.moved)return
    d.source.classList.remove('hd-sizing','hd-moving')
    shell.classList.remove('hd-drag')
    el('lines').hidden=false
    clearHints()
    if(cancel||!d.proposal){reflow();return}
    if(d.kind==='move'&&!edit){
      const j=ids.find(i=>i!==d.id&&d.original[i]&&d.proposal[i][0]===d.original[d.id][0]&&d.proposal[i][1]===d.original[d.id][1])
      if(j!==undefined)exchange(d.id,j)
      else reflow()
    }else updateLayout(d.proposal)
  }
  board.addEventListener('pointerdown',begin)
  board.addEventListener('pointermove',move)
  board.addEventListener('pointerup',e=>end(e))
  for(const name of ['pointercancel','lostpointercapture'])board.addEventListener(name,e=>end(e,true))
  window.addEventListener('blur',()=>end(null,true))
  window.addEventListener('keydown',e=>{
    if(e.isComposing||document.querySelector('dialog[open]'))return
    if(e.key==='Escape'){
      if(drag)end(null,true)
      else if(edit)endEdit(false)
      else if(zoom)openFocus(active)
      else return
      e.preventDefault()
      return
    }
    if(drag)return
    if(edit){
      if((e.ctrlKey||e.metaKey)&&['KeyZ','KeyY'].includes(e.code)){
        e.preventDefault()
        historyStep(e.code==='KeyY'||e.shiftKey)
      }
      return
    }
    if(e.altKey&&!e.ctrlKey&&!e.shiftKey&&['Digit1','Digit2','Digit3'].includes(e.code)){
      e.preventDefault()
      visit(Number(e.code.slice(-1))-1,true)
    }
  })
  try{restore(JSON.parse(localStorage.getItem(layoutKey)))}catch{}
  render()
  const observer=new ResizeObserver(()=>{
    if(drag)end(null,true)
    reflow()
    if(area.scrollWidth>area.clientWidth)reveal(active)
  })
  observer.observe(area)
  function update(i,changes){
    const chat=Object.assign(chats[i],changes),card=cards[i]
    card.node.dataset.host=chat.host
    card.node.setAttribute('aria-label',chat.host+' · '+chat.subject)
    card.hide.setAttribute('aria-label','Свернуть '+chat.host)
    card.field.setAttribute('aria-label','Сообщение · '+chat.host+' · '+chat.subject)
    if(card.host.dataset.name!==chat.host){
      card.host.dataset.name=chat.host
      card.host.innerHTML=device(i)
    }
    card.zoom.setAttribute('aria-label',zoom?'Выйти из фокуса':'Фокус · '+chat.host)
    card.header.querySelector('.hd-status').outerHTML=status(i)
    card.node.querySelector('.hd-subject').textContent=chat.subject
    const chip=el('strip').querySelector('[data-id="'+i+'"]')
    if(chip){
      chip.dataset.host=chat.host
      chip.innerHTML=device(i)+key(i)+'<span class="hd-short">'+safe(chat.subject)+'</span>'+status(i)+icon(zoom?'focus':'plus',14)
    }
  }
  root.querySelectorAll('[data-tooltip]').forEach(n=>n.title=n.dataset.tooltip)
  window.handoff={cards,chats,update,icon,visit,focus(i){if(!zoom||active!==i)openFocus(i)},
    snapshot:()=>!edit&&!drag&&JSON.parse(JSON.stringify(snapshot())),
    apply(p){if(!edit&&!drag){restore(p);commit('Рабочее место открыто');reveal(active)}}}
})()
