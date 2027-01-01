'use strict'
;(()=>{
const $=id=>document.getElementById(id)
const dialog=$('call'),mute=$('call-mute'),action=$('call-action')
const buttons=new Map()
let live,consent
const changed=(node,text)=>{if(node.textContent!==text)node.textContent=text}
const activities={command:'Выполняю команду',files:'Изменяю файлы',search:'Ищу информацию',
  tool:'Проверяю данные',thinking:'Думаю'}
function update(s){
  const b=buttons.get(s)
  if(b)b.disabled=live?live.s!==s:!s.connected||!s.state||s.busy||!!s.state.pending.length||!!s.state.queued
  if(live?.s===s)draw(live)
}
function refresh(){for(const [s] of buttons)update(s)}
function fold(){
  if(!live)return
  dialog.close()
  live.bar.hidden=false
}
function show(v){
  v.bar.hidden=true
  if(!dialog.open)dialog.showModal()
}
function draw(v){
  if(v!==live)return
  const now=Date.now(),state=v.s.state,pending=!!(v.report?.pending||state?.pending?.length)
  const working=!!(v.report?.working||state?.turnId)
  const unavailable=v.disconnected||v.linked&&now-v.ping>6000
  const quiet=v.muted||pending||unavailable||v.blocked||!v.ready
  if(v.mic)v.mic.enabled=!quiet
  const duration=v.ready?Math.floor((now-v.ready)/1000):0
  const stamp=[Math.floor(duration/60),duration%60].map(n=>String(n).padStart(2,'0')).join(':')
  changed($('call-time'),stamp)
  let mode='listen',status='Слушаю',detail='Можно говорить и перебивать'
  if(unavailable){
    mode='lost';status='Связь прервалась';detail='Микрофон на паузе'
  }else if(!v.ready){
    mode='loading';status=v.mic?'Подключаюсь':'Включаю микрофон'
    detail=v.mic?'Устанавливаю связь с Codex':'Разрешите доступ к микрофону'
  }else if(pending){
    mode='wait';status='Жду подтверждения';detail='Микрофон на паузе. Проверьте запрос в чате.'
  }else if(v.blocked){
    mode='wait';status='Включите звук';detail='Браузер приостановил воспроизведение'
  }else if(now<v.speaking){
    mode='speaking';status='Говорю';detail=working?'Задача выполняется на '+v.host:'Можно перебить'
  }else if(working){
    mode='work';status=activities[v.report?.activity]||'Выполняю задачу'
    detail='На '+v.host+' · '+(v.muted?'микрофон выключен':'можно уточнить голосом')
  }else if(v.thinking>now){
    mode='work';status='Думаю';detail='Готовлю ответ'
  }else if(v.muted){
    mode='muted';status='Микрофон выключен';detail='Нажмите на микрофон, чтобы продолжить'
  }else if(v.heard>now){
    detail='Слышу вас'
  }else if(v.waiting&&now-v.waiting>14000){
    mode='wait';status='Жду ответ';detail='Связь есть, новых событий от Codex пока нет'
  }
  dialog.dataset.mode=mode
  changed($('call-status'),status)
  changed($('call-detail'),detail)
  action.hidden=!v.blocked&&!(pending&&state?.pending?.length)
  changed(action,pending?'Проверить запрос':'Включить звук')
  mute.disabled=!v.ready||!!pending
  mute.setAttribute('aria-pressed',String(!!v.muted))
  changed(mute.querySelector('span'),v.muted?'Включить микрофон':'Выключить микрофон')
  changed(v.summary,'Harbor · '+status+' · '+stamp)
  changed($('call-you'),v.report?.user||'')
  changed($('call-answer'),v.report?.assistant||'')
}
async function keepAwake(v){
  if(!navigator.wakeLock)return
  try{
    const lock=await navigator.wakeLock.request('screen')
    if(live===v)v.lock=lock
    else await lock.release()
  }catch{} // Power saving mode can deny a screen lock.
}
function stop(message){
  const v=live
  if(!v)return
  live=null
  clearInterval(v.timer)
  clearTimeout(v.next)
  v.abort.abort()
  if(v.lock)void v.lock.release().catch(()=>{})
  v.stream?.getTracks().forEach(t=>t.stop())
  v.pc?.close()
  v.audio.pause()
  v.audio.srcObject=null
  v.audio.remove()
  v.bar.remove()
  if(dialog.open)dialog.close()
  changed($('call-you'),'');changed($('call-answer'),'')
  if(v.started)void v.rpc('stop').catch(()=>{})
  refresh()
  if(message)v.toast(message)
}
async function pulse(v){
  if(live!==v)return
  try{
    const reply=await v.rpc('pulse')
    if(live!==v)return
    if(reply.ended)return stop('Звонок окончен. Задачи остаются в чате.')
    if(!reply.live)throw Error('Звонок завершён.')
    v.report=reply
    v.ping=Date.now()
    draw(v)
    v.next=setTimeout(()=>pulse(v),1600)
  }catch(e){if(live===v)stop(e.message)}
}
async function sound(v){
  try{await v.audio.play();v.blocked=false}catch{v.blocked=true}
  draw(v)
}
// Use the WebRTC receiver for speech, never play transcript deltas through TTS.
async function tick(v){
  if(live!==v)return
  const now=Date.now()
  if(document.hidden||v.s.epoch!==v.epoch||v.s.c.node.hidden||!v.s.c.node.classList.contains('hd-active'))
    return stop('Звонок завершён при смене чата или экрана.')
  if(v.linked&&(now-v.ping>9700||v.disconnected&&now-v.disconnected>5000))
    return stop('Связь потеряна. Звонок завершён, проверьте чат.')
  if(!v.ready&&now-v.since>40000)return stop('Подключение заняло слишком много времени. Проверьте микрофон и сеть.')
  draw(v)
  if(!v.ready||v.checking)return
  v.checking=true
  try{
    const stats=await v.pc.getStats()
    for(const entry of stats.values()){
      if(entry.kind!=='audio')continue
      if(entry.type==='inbound-rtp'&&(entry.audioLevel>0.008||entry.totalAudioEnergy>v.energy+0.00001)){
        v.speaking=Date.now()+480
        v.thinking=v.waiting=0
      }
      if(entry.type==='inbound-rtp')v.energy=entry.totalAudioEnergy||0
    }
  }catch{}finally{v.checking=false}
}
function listen(v){
  const pc=v.pc,channel=pc.createDataChannel('oai-events')
  const lost=()=>{if(live===v)stop('Голосовая связь прервалась. Проверьте чат перед новым звонком.')}
  const check=()=>{
    if(live!==v)return
    if(['closed','failed'].includes(pc.connectionState)||pc.iceConnectionState==='failed')return lost()
    const disconnected=pc.connectionState==='disconnected'||pc.iceConnectionState==='disconnected'
    v.disconnected=disconnected?v.disconnected||Date.now():0
    if(!v.ready&&channel.readyState==='open'&&pc.remoteDescription&&
       (pc.connectionState==='connected'||['connected','completed'].includes(pc.iceConnectionState)))v.ready=Date.now()
    draw(v)
  }
  channel.onopen=pc.onconnectionstatechange=pc.oniceconnectionstatechange=check
  channel.onclose=channel.onerror=lost
  channel.onmessage=e=>{
    if(live!==v||typeof e.data!=='string')return
    let type
    try{type=JSON.parse(e.data).type}catch{return}
    const now=Date.now()
    if(type==='error')return lost()
    if(type==='input_transcript.added'){
      v.heard=now+1200
      v.waiting=now
    }
    if(type==='turn.created'||type==='delegation.created')v.thinking=now+11000
    if(type==='output_transcript.added'){
      v.speaking=now+950
      v.waiting=v.thinking=0
    }
    draw(v)
  }
  pc.ontrack=({track})=>{
    if(live!==v||track.kind!=='audio')return
    track.onended=lost
    v.audio.srcObject=new MediaStream([track])
    void sound(v)
  }
  return check
}
async function begin(s,{call,host,toast,visit}){
  if(live){if(live.s===s)show(live);return}
  if(!s.connected||!s.state||s.busy||s.state.pending.length)return
  if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia||!window.RTCPeerConnection)
    return toast('Для звонка нужен HTTPS и браузер с поддержкой микрофона и WebRTC.')
  visit(s.i)
  const name=host()||'Этот ПК'
  const target=JSON.stringify([s.host,s.id,s.state.meta.cwd])
  if(consent!==target&&!confirm('Начать разговор с Harbor на '+name+'?\n\nЗвук передаётся в OpenAI. Действуют лимиты Codex и права выбранного чата. При полном доступе команды могут выполняться без подтверждения. При уходе в фон звонок завершится.'))return
  consent=target
  window.harborMobile.silence()
  const route={callId:crypto.randomUUID(),threadId:s.id,host:s.host}
  const v=live={s,host:name,toast,since:Date.now(),epoch:s.epoch,energy:0,abort:new AbortController(),
    audio:new Audio(),bar:document.createElement('div'),summary:document.createElement('button')}
  v.rpc=(op,args)=>call('voice',{...route,op,...args},op==='stop'?undefined:v.abort.signal,false)
  v.audio.autoplay=true
  v.audio.setAttribute('playsinline','')
  v.audio.hidden=true
  document.body.append(v.audio)
  v.bar.className='call-bar'
  v.summary.onclick=()=>show(v)
  const end=document.createElement('button')
  end.textContent='Завершить'
  end.onclick=()=>stop()
  v.bar.append(v.summary,end)
  s.query('action-hint').before(v.bar)
  changed($('call-host'),name)
  changed($('call-title'),s.state.meta.title||'Codex')
  refresh()
  show(v)
  void keepAwake(v)
  v.timer=setInterval(()=>tick(v),300)
  try{
    const stream=await navigator.mediaDevices.getUserMedia({video:false,
      audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1}})
    if(live!==v){stream.getTracks().forEach(t=>t.stop());return}
    v.stream=stream
    v.mic=stream.getAudioTracks()[0]
    v.mic.enabled=false
    v.mic.onended=()=>{if(live===v)stop('Микрофон отключён. Звонок завершён.')}
    const pc=v.pc=new RTCPeerConnection({iceServers:[]})
    pc.addTrack(v.mic,stream)
    const check=listen(v)
    await pc.setLocalDescription(await pc.createOffer())
    if(live!==v)return
    v.started=true
    const reply=await v.rpc('start',{sdp:pc.localDescription.sdp,cwd:s.state.meta.cwd})
    if(live!==v)return
    v.linked=true
    v.ping=Date.now()
    void pulse(v)
    await pc.setRemoteDescription({type:'answer',sdp:reply.sdp})
    check()
  }catch(error){
    if(live!==v)return
    stop(!v.mic?'Нет доступа к микрофону. Проверьте разрешение в браузере.':
      error.name==='Error'?error.message:'Не удалось установить голосовую связь. Проверьте сеть и обновите Codex.')
  }
}
function wire(s,tools){
  const b=document.createElement('button')
  b.type='button'
  b.className='call-phone'
  b.disabled=true
  b.title='Разговор с Harbor'
  b.setAttribute('aria-label',b.title)
  b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3H4a2 2 0 0 0-2 2C3 14 10 21 19 22a2 2 0 0 0 2-2v-3l-5-2-2 2a19 19 0 0 1-7-7l2-2Z"/><path d="M14 4q6 0 6 6M14 8q2 0 2 2"/></svg><span>Harbor</span>'
  s.startCall=(shortcut=false)=>{
    if(shortcut)consent=null
    if(window.harborOffice?.active)return tools.toast('Заверши разговор с оркестратором.')
    return begin(s,tools)
  }
  b.onclick=()=>s.startCall()
  buttons.set(s,b)
  s.query('ide-tabs').before(b)
  s.openQuestion=()=>tools.review(s)
}
$('call-end').onclick=()=>stop('Звонок завершён. Задачи остаются в чате.')
$('call-fold').onclick=fold
mute.onclick=()=>{if(live){live.muted=!live.muted;draw(live)}}
action.onclick=()=>{
  if(!live)return
  if(live.s.state?.pending?.length){fold();live.s.openQuestion()}
  else void sound(live)
}
dialog.oncancel=e=>{e.preventDefault();stop()}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
window.addEventListener('pagehide',()=>stop())
window.addEventListener('offline',()=>stop('Нет сети. Звонок завершён.'))
$('handoff-desk').addEventListener('hd-active',e=>{if(live&&live.s.i!==e.detail)stop('Звонок завершён при переходе в другой чат.')})
window.harborCall={wire,update,stop,leaving(s){if(live?.s===s)stop()},get active(){return !!live}}
})()
