'use strict'
;(()=>{
let install,registration,speech,listening,push=false,micConsent=false
const speaker='M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14'
const node=(tag,cls,text)=>{
  const n=document.createElement(tag)
  n.className=cls||''
  n.textContent=text||''
  return n
}
const button=(text,action,cls='')=>{
  const b=node('button',cls,text)
  b.type='button'
  b.onclick=action
  return b
}
const glyph=(d,title,action)=>{
  const b=button('',action,'phone-tool')
  b.setAttribute('aria-label',title)
  b.title=title
  b.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+d+'"/></svg>'
  return b
}
addEventListener('beforeinstallprompt',e=>{e.preventDefault();install=e})
function start(device,focus,openEvent,{get,save,toast,preferences}){
  const key='autoSpeech.'+(device||'guest')
  const quick=glyph(speaker,'Автоозвучка',()=>speech.playing?speech.stop():preferences())
  quick.id='audio-control'
  function update(mode,playing){
    quick.hidden=mode==='off'&&!playing
    quick.title=playing?'Остановить озвучку':'Автоозвучка · '+window.harborSpeech.modes[mode]
    quick.setAttribute('aria-label',quick.title)
    quick.setAttribute('aria-pressed',String(playing))
    quick.querySelector('path').setAttribute('d',playing?'M6 6h12v12H6z':speaker)
  }
  const notify=message=>{
    const hint=document.querySelector('dialog[open] #speech-note')
    if(hint)hint.textContent=message
    else toast(message)
  }
  speech=window.harborSpeech.create({initial:get(key,'off'),save:value=>save(key,value),update,
    recording:()=>!!listening||window.harborCall?.active||window.harborOffice?.active,notify})
  if(speech.available){
    update(speech.mode,false)
    document.querySelector('#settings').after(quick)
  }
  document.querySelector('#handoff-desk').addEventListener('hd-active',silence)
  addEventListener('pagehide',silence)
  if(!device||!navigator.serviceWorker)return
  registration=navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'})
    .then(()=>navigator.serviceWorker.ready).catch(()=>null)
  navigator.serviceWorker.addEventListener('message',e=>{
    if(e.data?.type==='openSlot'&&[0,1,2].includes(e.data.slot))focus(e.data.slot)
    if(e.data?.type==='openEvent')openEvent?.(e.data.ref)
  })
  registration.then(r=>r?.pushManager?.getSubscription()).then(sub=>{push=!!sub}).catch(()=>{})
}
async function disconnect(){
  try{await (await (await registration)?.pushManager?.getSubscription())?.unsubscribe()}catch{}
}
function silence(){
  speech?.stop()
  listening?.cancel()
}
function reader(who,text){
  if(!speech?.available)return
  const b=glyph(speaker,'Прослушать ответ',()=>{
    listening?.cancel()
    speech.play(b,text,true)
  })
  who.append(b)
}
function speechSettings(body){
  const title=node('label','speech-label','Автоозвучка')
  title.htmlFor='auto-speech'
  if(!speech.available){
    body.append(node('p','muted','Этот браузер не поддерживает озвучку ответов.'))
    return
  }
  const modes=node('select')
  modes.id=title.htmlFor
  for(const [key,name] of Object.entries(window.harborSpeech.modes))modes.add(new Option(name,key))
  modes.value=speech.mode
  const sample=button('Проба голоса',()=>{sync();speech.play(sample,'Привет! Так звучат мои ответы.',true)},'speech-test')
  sample.setAttribute('aria-label','Проверить голос')
  const row=node('div','row'),hint=node('p','muted'),permission=node('label','row muted speech-permission')
  hint.id='speech-note'
  hint.setAttribute('role','status')
  modes.setAttribute('aria-describedby',hint.id)
  const allow=node('input')
  allow.type='checkbox'
  allow.checked=speech.network
  allow.onchange=()=>{speech.network=allow.checked}
  permission.append(allow,'Разрешаю браузеру передавать текст сетевой службе озвучки до перезагрузки страницы, если нет русского голоса на устройстве.')
  function sync(){
    hint.textContent={
      off:'Ответы можно слушать вручную. Нажми динамик рядом с ответом.',
      dictation:'Нажми микрофон в Harbor и отправь распознанный текст. Телефон прочитает итоговый ответ выбранного чата.',
      always:'Телефон читает новые итоговые ответы выбранного чата, пока Harbor открыт.'
    }[speech.mode]
    allow.checked=speech.network
    permission.hidden=speech.mode==='off'||!!speech.voice()&&!speech.network
  }
  modes.onchange=()=>{speech.configure(modes.value);sync()}
  sync()
  const dialog=body.closest('dialog')
  window.speechSynthesis.addEventListener?.('voiceschanged',sync)
  dialog.addEventListener('close',()=>window.speechSynthesis.removeEventListener?.('voiceschanged',sync),{once:true})
  row.append(modes,sample)
  body.append(title,row,hint,permission)
}
async function photo(file){
  if(!file.type.startsWith('image/')||file.size>25*1024*1024)throw Error('Выбери фото до 25 МБ.')
  const image=new Image(),src=URL.createObjectURL(file)
  try{
    image.src=src
    await image.decode()
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')
    for(let edge=1800;edge>=700;edge=Math.floor(edge*.76)){
      const scale=Math.min(1,edge/Math.max(image.naturalWidth,image.naturalHeight))
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale))
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
      ctx.fillStyle='#fff'
      ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(image,0,0,canvas.width,canvas.height)
      const url=canvas.toDataURL('image/jpeg',.84)
      if(url.startsWith('data:image/jpeg;base64,')&&url.length<=1200000)return url
    }
    throw Error('Уменьши фотографию и попробуй снова.')
  }finally{URL.revokeObjectURL(src)}
}
function media(s,changed,toast){
  const field=s.c.field,compose=s.query('hd-compose'),tray=node('div','phone-tray')
  const input=node('input')
  input.type='file';input.accept='image/*';input.multiple=true;input.hidden=true
  const camera=glyph('M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0','Прикрепить фото',()=>input.click())
  let attachments=[],revision=0,processing=false,mic
  compose.before(tray)
  compose.prepend(camera,input)
  function draw(){
    tray.replaceChildren()
    for(const url of attachments){
      const remove=button('',()=>{
        attachments.splice(Array.from(tray.children).indexOf(remove),1)
        draw()
      },'remove-photo')
      remove.setAttribute('aria-label','Убрать фото')
      const preview=node('img')
      preview.src=url;preview.alt=''
      remove.append(preview,node('span','','×'))
      tray.append(remove)
    }
    if(processing)tray.append(node('span','','Готовлю фото…'))
    tray.hidden=!tray.childNodes.length
    changed()
  }
  input.onchange=async()=>{
    const selected=[...input.files],current=revision
    input.value=''
    if(selected.length+attachments.length>3)return toast('Можно приложить до трёх фотографий.')
    processing=true;draw()
    try{
      for(const file of selected){
        const url=await photo(file)
        if(revision!==current)return
        attachments.push(url)
      }
    }catch{toast('Не удалось прочитать фото. Выбери изображение до 25 МБ.')}
    finally{if(revision===current){processing=false;draw()}}
  }
  const voice=glyph('M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3 M9 22h6','Диктовать сообщение',()=>{
    if(window.harborCall?.active)return toast('Сначала завершите разговор с Harbor.')
    speech.stop()
    const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition
    if(!Recognition){field.focus();toast('Для диктовки нажми микрофон на клавиатуре устройства.');return}
    if(mic){mic.stop();return}
    listening?.cancel()
    if(!micConsent&&!confirm('Для диктовки браузер может передавать звук своей службе распознавания. Текст появится в черновике. Продолжить?'))return
    micConsent=true
    const r=mic=new Recognition()
    r.lang='ru-RU';r.continuous=false;r.interimResults=false
    const finish=()=>{
      if(mic!==r)return
      mic=null;listening=null;voice.removeAttribute('aria-pressed');changed()
    }
    listening={cancel(){finish();r.abort()}}
    voice.setAttribute('aria-pressed','true')
    r.onresult=e=>{
      if(mic!==r)return
      const words=Array.from(e.results).slice(e.resultIndex).filter(x=>x.isFinal).map(x=>x[0].transcript).join(' ').trim()
      if(!words)return
      const next=[field.value,words].filter(Boolean).join(' ').slice(0,field.maxLength)
      if(next.trim()!==field.value.trim())s.dictated=true
      field.value=next
      changed()
    }
    r.onerror=()=>{if(mic===r)toast('Не получилось распознать речь. Проверь микрофон или используй диктовку клавиатуры.');finish()}
    r.onend=finish
    try{r.start();changed()}catch{r.onerror()}
  })
  s.query('hd-send').before(voice)
  field.addEventListener('beforeinput',()=>{
    if(field.selectionStart===0&&field.selectionEnd===field.value.length)s.dictated=false
  })
  field.addEventListener('input',e=>{
    if(!field.value.trim())s.dictated=false
    else if(e.inputType==='insertFromDictation')s.dictated=true
  })
  tray.hidden=true
  return {
    images:()=>attachments.slice(),busy:()=>!!mic||processing,
    restore(images){attachments=images.slice();draw()},
    update(){
      camera.disabled=!s.state||s.busy||processing||attachments.length>=3
      voice.disabled=!s.state||s.busy
      for(const b of tray.querySelectorAll('button'))b.disabled=s.busy||processing
    },
    clear(){
      revision++;processing=false;attachments=[];tray.hidden=true;tray.replaceChildren()
      if(mic)listening?.cancel()
    }
  }
}
function settings({body,call,active,device}){
  const info=text=>node('p','muted',text)
  if(!device){body.append(info('Временный доступ. Для постоянного входа и Web Push подключи доверенное устройство через значок телефона в Harbor.'));return}
  body.append(node('h3','','Доверенное устройство'),info('Привязка '+device.slice(0,6)+' · Постоянный адрес '+location.origin+'/'))
  if(!matchMedia('(display-mode: standalone)').matches&&!navigator.standalone){
    if(install)body.append(button('Установить Harbor',async()=>{await install.prompt();install=null}))
    else body.append(info('На iPhone выбери «Поделиться» → «На экран Домой». На компьютере используй установку приложения в меню браузера.'))
  }
  body.append(node('h3','','Уведомления на экране блокировки'))
  if(!registration||!window.PushManager||!window.Notification){
    body.append(info('Открой приложение с домашнего экрана или используй браузер с поддержкой Web Push.'))
    return
  }
  const status=info('Служба уведомлений браузера получит зашифрованное событие об ответе, ошибке или запросе в открытых чатах. Текст чатов остаётся в Harbor.')
  const toggle=button('Включить уведомления',()=>change(!push)),test=button('Проверить',()=>change(null))
  let reg,key
  const sync=()=>{
    toggle.textContent=push?'Выключить уведомления':'Включить уведомления'
    test.hidden=!push
  }
  const change=async enable=>{
    toggle.disabled=test.disabled=true
    try{
      if(enable&&await Notification.requestPermission()!=='granted')throw Error('Разреши уведомления в настройках устройства.')
      if(!reg?.pushManager)throw Error('Открой установленное приложение с домашнего экрана.')
      if(enable===null){
        await call('pushTest')
        status.textContent='Служба приняла проверочное уведомление.'
      }else if(enable){
        const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key})
        await call('pushSave',{subscription:sub.toJSON()})
        push=true;status.textContent='Уведомления включены. Проверь их доставку на устройстве.'
      }else{
        await call('pushOff')
        await disconnect()
        push=false;status.textContent='Уведомления выключены.'
      }
    }catch(e){
      status.textContent=e.name==='Error'?e.message:'Проверь разрешения, подключение и поддержку Web Push на устройстве.'
      if(enable===true&&!push)await disconnect()
    }
    finally{if(active()){toggle.disabled=test.disabled=false;sync()}}
  }
  toggle.disabled=test.disabled=true
  sync()
  const row=node('div','row')
  row.append(toggle,test);body.append(status,row)
  Promise.all([registration,call('pushKey')]).then(async([worker,cfg])=>{
    if(!active()||!worker?.pushManager)return
    reg=worker
    key=Uint8Array.from(atob(cfg.key.replaceAll('-','+').replaceAll('_','/').padEnd(88,'=')),ch=>ch.charCodeAt(0))
    const sub=await reg.pushManager.getSubscription()
    if(!active())return
    const old=sub?.options?.applicationServerKey
    const same=!old||old.byteLength===key.length&&new Uint8Array(old).every((v,i)=>v===key[i])
    push=!!sub&&same&&cfg.enabled
    if(sub&&!same)await sub.unsubscribe()
    toggle.disabled=test.disabled=false
    sync()
  }).catch(()=>{status.textContent='Не удалось проверить подписку. Открой настройки ещё раз.'})
}
window.harborMobile={start,settings,speechSettings,disconnect,media,reader,silence,track:()=>speech.track(),pushOn:()=>push}
})()
