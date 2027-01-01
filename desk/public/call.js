'use strict'
;(()=>{
const $=id=>document.getElementById(id)
const dialog=$('call'),mute=$('call-mute'),action=$('call-action')
const buttons=new Map(),stage=window.harborStage
let live,consent
const changed=(node,text)=>{if(node.textContent!==text)node.textContent=text}
const activities={specialist:'Жду специалиста',knowledge:'Ищу в знаниях',advice:'Готовлю ответ',command:'Выполняю команду',files:'Изменяю файлы',search:'Ищу информацию',
  tool:'Проверяю данные',thinking:'Думаю'}
function update(s){
  const b=buttons.get(s)
  if(b)b.disabled=live?live.s!==s:!s.connected||!s.state||s.busy||!!s.state.pending.length||!!s.state.queued
  if(live?.s===s)draw(live)
}
function refresh(){for(const [s] of buttons)update(s)}
function fold(){
  if(!live)return
  stage.pause()
  dialog.close()
  live.bar.hidden=false
}
function show(v){
  if(v!==live)return
  v.bar.hidden=true
  if(!dialog.open)dialog.showModal()
  stage.open(enabled=>{
    v.mapRev++
    v.graph=enabled?v.routeGraph:null
    draw(v)
  })
  draw(v)
}
function draw(v){
  if(v!==live)return
  const now=Date.now(),state=v.s?.state,pending=!!(v.report?.pending||state?.pending?.length)
  const review=v.report?.review&&v.report.review!==v.reviewed
  const working=!!(v.report?.working||state?.turnId)
  const unavailable=v.closing||v.disconnected||v.linked&&now-v.ping>6000
  const quiet=v.muted||pending||unavailable||v.blocked||!v.ready||!!v.intro
  if(v.mic)v.mic.enabled=!quiet
  const duration=v.ready?Math.floor((now-v.ready)/1000):0
  const stamp=[Math.floor(duration/60),duration%60].map(n=>String(n).padStart(2,'0')).join(':')
  changed($('call-time'),stamp)
  let mode='listen',status='Слушаю',detail='Можно говорить и перебивать'
  if(v.closing){
    mode='wait';status='Завершаю звонок';detail='Микрофон выключен'
  }else if(unavailable){
    mode='lost';status='Связь прервалась';detail='Микрофон на паузе'
  }else if(!v.ready){
    mode='loading';status=v.mic?'Подключаюсь':'Включаю микрофон'
    detail=v.mic?'Устанавливаю связь с Codex':'Разрешите доступ к микрофону'
  }else if(pending){
    mode='wait';status='Жду подтверждения';detail='Микрофон на паузе. Проверьте запрос в чате.'
  }else if(v.blocked||v.introBlocked){
    mode='wait';status='Включите звук';detail='Браузер приостановил воспроизведение'
  }else if(v.intro&&!v.intro.started){
    mode='loading';status='Готовлю приветствие';detail='Микрофон на паузе'
  }else if(v.intro){
    mode='speaking';status='Говорю';detail='Приветствие · микрофон на паузе'
  }else if(now<v.speaking){
    mode='speaking';status='Говорю';detail=working&&!v.office?'Задача выполняется на '+v.host:'Можно перебить'
  }else if(working){
    mode='work';status=activities[v.report?.activity]||'Выполняю задачу'
    detail=v.office?'Можно уточнить голосом':'На '+v.host+' · '+(v.muted?'микрофон выключен':'можно уточнить голосом')
  }else if(v.thinking>now){
    mode='work';status='Думаю';detail='Готовлю ответ'
  }else if(v.muted){
    mode='muted';status='Микрофон выключен';detail='Нажмите на микрофон, чтобы продолжить'
  }else if(v.heard>now){
    detail='Слышу вас'
  }else if(v.waiting&&now-v.waiting>14000){
    mode='wait';status='Жду ответ';detail='Связь есть, новых событий от Codex пока нет'
  }
  const proposal=review&&!pending&&!v.blocked&&!unavailable&&v.ready
  const missingAudio=v.report?.resultId&&v.report.resultId!==v.openedResult&&now-v.resultAt>8500&&
    !(v.speaking>=v.resultAt||v.heard>=v.resultAt)
  const silent=v.office&&(v.report?.silent||missingAudio)&&!v.blocked&&!unavailable
  if(proposal)detail='Есть предложение. Проверьте текст и получателя.'
  else if(silent){
    detail=v.report?.resultId?'Откройте ответ специалиста в поручениях.':'Ответ доступен в диалоге.'
    status=v.report?.resultId?'Ответ готов':'Проверьте озвучку';mode='wait'
  }
  dialog.toggleAttribute('data-urgent',!!(pending||unavailable||v.blocked||v.introBlocked||proposal||silent))
  dialog.dataset.mode=mode
  changed($('call-status'),status)
  changed($('call-detail'),detail)
  action.hidden=!proposal&&!silent&&!v.blocked&&!v.introBlocked&&!(pending&&state?.pending?.length)
  changed(action,proposal?'Проверить поручение':silent?'К ответу':pending?'Проверить запрос':'Включить звук')
  mute.disabled=!v.ready||!!pending
  mute.setAttribute('aria-pressed',String(!!v.muted))
  mute.setAttribute('aria-label',v.muted?'Включить микрофон':'Выключить микрофон')
  changed(mute.querySelector('span'),v.muted?'Выключен':'Микрофон')
  changed(v.summary,'Harbor · '+status+' · '+stamp)
  const user=v.report?.last==='user'||!v.report?.assistant
  const caption=((user?v.report?.user:v.report?.assistant)||'').replace(/\s+([,.!?])/g,'$1').trim()
  const value=caption.length>136?'…'+caption.slice(-135):caption
  changed($('call-you'),user?value:'')
  changed($('call-answer'),v.intro?.started?v.intro.text:user?'':value)
  stage.render(mode,v.graph,v.amplitude)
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
  clearTimeout(v.introTimer)
  if(v.intro?.speech)window.speechSynthesis.cancel()
  v.intro=null
  v.player?.close()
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
  stage.dispose()
  if(dialog.open)dialog.close()
  changed($('call-you'),'');changed($('call-answer'),'')
  if(v.started)void v.rpc('stop').catch(()=>{})
  v.office?.ended()
  refresh()
  if(message)v.toast(message)
}
async function pulse(v){
  if(live!==v||v.polling)return
  v.polling=true
  try{
    const rev=v.mapRev
    const now=Date.now()
    const reply=await v.rpc('pulse',{map:stage.enabled,...(v.office?{busy:!!v.blocked||now<v.speaking||now<v.heard}:{})})
    if(live!==v)return
    if(reply.ended)return stop('Звонок окончен. Задачи остаются в чате.')
    if(v.closing)return stop('Голосовая связь прервалась. Проверьте чат перед новым звонком.')
    if(!reply.live)throw Error('Звонок завершён.')
    if(rev===v.mapRev&&stage.enabled)v.graph=reply.graph||v.routeGraph
    // A successful RPC only acknowledges the text. Do not retry an uncertain
    // readout. Offer the exact receipt when the media channel stays quiet.
    if(reply.resultId&&reply.resultId!==v.report?.resultId)v.resultAt=Date.now()
    v.report=reply
    v.ping=Date.now()
    draw(v)
    v.next=setTimeout(()=>pulse(v),1600)
  }catch(e){if(live===v)stop(e.message)}
  finally{v.polling=false}
}
// The gateway renders a fixed WAV. Neither a transcript nor an acknowledged
// Realtime append proves the phone received audio before the first user turn.
function prepareWelcome(rpc){
  let ctx
  try{
    ctx=new (window.AudioContext||window.webkitAudioContext)()
    void ctx.resume().catch(()=>{})
    const prime=ctx.createBufferSource()
    prime.buffer=ctx.createBuffer(1,1,ctx.sampleRate)
    prime.connect(ctx.destination)
    prime.start()
  }catch{void ctx?.close().catch(()=>{});return}
  const buffer=rpc({op:'welcomeAudio'}).then(async({wav})=>{
    if(!wav||ctx.state==='closed')return
    const bytes=Uint8Array.from(atob(wav),c=>c.charCodeAt(0))
    const decoded=await ctx.decodeAudioData(bytes.buffer)
    if(decoded.duration>=2&&decoded.duration<=11&&decoded.getChannelData(0).some(x=>Math.abs(x)>0.01))return decoded
  }).catch(()=>null)
  return {ctx,buffer,close(){if(ctx.state!=='closed')void ctx.close().catch(()=>{})}}
}
function welcome(v){
  if(!v.office||!v.ready||v!==live||v.greeted||v.blocked||v.closing||v.disconnected)return
  v.greeted=true
  const text=window.officeTalk.greeting
  v.intro={text}
  const finish=failed=>{
    if(live!==v||!v.intro)return
    clearTimeout(v.introTimer)
    const speech=v.intro.speech
    v.intro=null
    if(failed&&speech)speechSynthesis.cancel()
    v.introBlocked=false
    v.player?.close()
    if(failed)v.toast('Не удалось воспроизвести приветствие. Можно говорить.')
    draw(v)
  }
  const timeout=ms=>{
    clearTimeout(v.introTimer)
    v.introTimer=setTimeout(()=>finish(true),ms)
  }
  timeout(8000)
  draw(v)
  void Promise.resolve(v.player?.buffer).then(buffer=>{
    if(v!==live||!v.intro)return
    if(!buffer){
      const u=v.intro.speech=new SpeechSynthesisUtterance(text)
      u.lang='ru-RU'
      u.onstart=()=>{if(v===live&&v.intro){v.intro.started=true;draw(v)}}
      u.onend=()=>finish(false)
      u.onerror=()=>finish(true)
      timeout(12000)
      speechSynthesis.speak(u)
      return
    }
    const {ctx}=v.player
    const source=ctx.createBufferSource()
    source.buffer=buffer
    source.connect(ctx.destination)
    source.onended=()=>finish(false)
    const play=()=>{
      if(v!==live||!v.intro||v.intro.started||ctx.state!=='running')return
      v.intro.started=true
      v.introBlocked=false
      timeout(12000)
      source.start()
      draw(v)
    }
    if(ctx.state==='running')play()
    else{
      v.introBlocked=true
      v.intro.unlock=()=>ctx.resume().then(play).catch(()=>{})
      v.intro.unlock()
      draw(v)
    }
  }).catch(()=>finish(true))
}
async function sound(v){
  try{await v.audio.play();v.blocked=false}catch{v.blocked=true}
  welcome(v)
  draw(v)
}
// Use the WebRTC receiver for speech, never play transcript deltas through TTS.
async function tick(v){
  if(live!==v)return
  const now=Date.now()
  if(document.hidden||!v.office&&(v.s.epoch!==v.epoch||v.s.c.node.hidden||!v.s.c.node.classList.contains('hd-active')))
    return stop('Звонок завершён при смене чата или экрана.')
  if(v.linked&&(now-v.ping>9700||v.disconnected&&now-v.disconnected>5000))
    return stop('Связь потеряна. Звонок завершён, проверьте чат.')
  if(!v.ready&&now-v.since>40000)return stop('Подключение заняло слишком много времени. Проверьте микрофон и сеть.')
  draw(v)
  if(!v.ready||v.checking)return
  v.checking=true
  try{
    const stats=await v.pc.getStats()
    let amplitude=0
    for(const entry of stats.values()){
      if(entry.kind!=='audio')continue
      if(entry.type==='inbound-rtp'||entry.type==='media-source'&&v.mic.enabled)
        amplitude=Math.max(amplitude,(entry.audioLevel||0)*5)
      if(entry.type==='inbound-rtp'&&(entry.audioLevel>0.008||entry.totalAudioEnergy>v.energy+0.00001)){
        v.speaking=Date.now()+480
        v.thinking=v.waiting=0
      }
      if(entry.type==='inbound-rtp')v.energy=entry.totalAudioEnergy||0
    }
    v.amplitude=amplitude
  }catch{}finally{v.checking=false}
}
function listen(v){
  const pc=v.pc,channel=pc.createDataChannel('oai-events')
  const lost=()=>{if(live===v)stop('Голосовая связь прервалась. Проверьте чат перед новым звонком.')}
  // The media channel can close before the next heartbeat reports a spoken
  // hang-up. Silence the mic immediately and read the final status once.
  const closed=()=>{
    if(live!==v||v.closing)return
    if(!v.linked)return lost()
    v.closing=true
    draw(v)
    clearTimeout(v.next)
    void pulse(v)
  }
  const check=()=>{
    if(live!==v)return
    if(pc.connectionState==='closed')return closed()
    if(pc.connectionState==='failed'||pc.iceConnectionState==='failed')return lost()
    const disconnected=pc.connectionState==='disconnected'||pc.iceConnectionState==='disconnected'
    v.disconnected=disconnected?v.disconnected||Date.now():0
    if(!v.ready&&channel.readyState==='open'&&pc.remoteDescription&&
       (pc.connectionState==='connected'||['connected','completed'].includes(pc.iceConnectionState)))v.ready=Date.now()
    welcome(v)
    draw(v)
  }
  channel.onopen=pc.onconnectionstatechange=pc.oniceconnectionstatechange=check
  channel.onclose=closed
  channel.onerror=lost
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
    track.onended=closed
    v.audio.srcObject=new MediaStream([track])
    void sound(v)
  }
  return check
}
async function begin(s,{call,host,toast,visit}){
  if(live){if(live.s===s)show(live);return}
  if(!s.connected||!s.state||s.busy||s.state.pending.length)return
  if(!supported())
    return toast('Для звонка нужен HTTPS и браузер с поддержкой микрофона и WebRTC.')
  visit(s.i)
  const name=host()||'Этот ПК'
  const target=JSON.stringify([s.host,s.id,s.state.meta.cwd])
  if(consent!==target&&!confirm('Начать разговор с Harbor на '+name+'?\n\nЗвук передаётся в OpenAI. Действуют лимиты Codex и права выбранного чата. При полном доступе команды могут выполняться без подтверждения. При уходе в фон звонок завершится.'))return
  consent=target
  return connect({s,toast,name,title:s.state.meta.title||'Codex',send:(args,signal)=>call('voice',args,signal,false),
    route:{threadId:s.id,host:s.host},params:{cwd:s.state.meta.cwd},mount:bar=>s.query('action-hint').before(bar)})
}
function supported(){
  return !!(window.isSecureContext&&navigator.mediaDevices?.getUserMedia&&window.RTCPeerConnection)
}
function officeCall(office,params,player){
  if(live){if(live.office===office)show(live);return}
  if(!supported())return office.toast('Для звонка нужен HTTPS и браузер с поддержкой микрофона и WebRTC.')
  if(document.hidden)return
  const policy=params.dispatchScope?'Включена автоотправка проверок и рабочих задач, включая правки кода. ':'Поручения отправляются только после проверки на экране. '
  if(!confirm('Позвонить оркестратору Harbor?\n\nЗвук и краткие ответы специалистов передаются в OpenAI. Ответы сохраняются в Harbor. '+(params.knowledge?'Включены знания. ':'')+policy+'При уходе в фон звонок завершится.'))return
  if(player)player.claimed=true
  return connect({office,player,toast:office.toast,name:'',title:'Оркестратор',route:{office:true},params,send:office.send,mount:office.mount})
}
async function connect({s,office,player,toast,name,title,route,params,send,mount}){
  window.harborMobile.silence()
  route.callId=crypto.randomUUID()
  const routeGraph={nodes:[{id:'home',title:'Harbor',kind:'home'}],edges:[]}
  if(s){
    routeGraph.nodes.push({id:'device',title:name,kind:'device'},{id:'chat',title,kind:'chat'})
    routeGraph.edges.push(['home','device'],['home','chat'],['device','chat'])
  }
  const v=live={s,office,player,host:name,toast,since:Date.now(),epoch:s?.epoch,energy:0,abort:new AbortController(),
    routeGraph,graph:stage.enabled?routeGraph:null,mapRev:0,
    audio:new Audio(),bar:document.createElement('div'),summary:document.createElement('button')}
  v.rpc=(op,args)=>send({...route,op,...args},op==='stop'?undefined:v.abort.signal)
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
  mount(v.bar)
  changed($('call-host'),name)
  changed($('call-title'),title)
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
    const reply=await v.rpc('start',{...params,sdp:pc.localDescription.sdp})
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
  if(live.s?.state?.pending?.length){fold();live.s.openQuestion()}
  else if(live.blocked||live.introBlocked){
    if(live.introBlocked)void live.intro.unlock()
    if(live.blocked)void sound(live)
  }
  else if(live.office&&live.report?.review&&live.reviewed!==live.report.review){
    live.reviewed=live.report.review
    fold()
    live.office.review(live.reviewed)
  }else if(live.office&&live.report?.resultId){
    live.openedResult=live.report.resultId
    fold()
    live.office.openResult(live.openedResult)
  }else if(live.office&&live.report?.silent){fold();live.office.openChat()}
}
dialog.oncancel=e=>{e.preventDefault();stop()}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
window.addEventListener('pagehide',()=>stop())
window.addEventListener('offline',()=>stop('Нет сети. Звонок завершён.'))
$('handoff-desk').addEventListener('hd-active',e=>{if(live?.s&&live.s.i!==e.detail)stop('Звонок завершён при переходе в другой чат.')})
window.harborCall={wire,update,stop,supported,officeCall,prepareWelcome,
  leaving(s){if(live?.s===s)stop()},
  owns(office){return !!office&&live?.office===office},
  get active(){return !!live}}
})()
