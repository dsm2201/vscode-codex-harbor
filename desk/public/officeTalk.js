'use strict'
// A hands-free dispatcher has a separate microphone lifecycle. Never mirror
// native Codex WebRTC transcript deltas into real user requests.
;(()=>{
  const greeting='Привет! Я Харбор, твой помощник и координатор специалистов. Чем могу помочь?'
  const words=s=>s.toLowerCase().replace(/ё/g,'е').replace(/[.,!…]+/gu,' ').trim().replace(/\s+/g,' ')
  const hang=s=>!s.includes('?')&&/^(?:(?:хара?бор|harbou?r) )?(?:(?:завершить|заверши|закончить|закончи) (?:разговор|вызов|звонок)|продолжай без меня|положи трубку|отключись)$/.test(words(s))
  // One fixed recording per page. Start fetching before the user dials.
  let recording
  function preload(rpc){
    if(!recording)recording=Promise.resolve().then(()=>rpc({op:'welcomeAudio'})).then(({wav})=>{
      if(!wav||wav.length>900000)throw Error('Missing recording')
      return Uint8Array.from(atob(wav),c=>c.charCodeAt(0))
    }).catch(()=>{recording=null;return null})
    return recording
  }
  function prepareWelcome(rpc){
    let ctx,source,timer,closed=false,started=false
    const close=()=>{
      if(closed)return
      closed=true
      clearTimeout(timer)
      if(!ctx)return
      ctx.onstatechange=null
      if(source&&started)source.stop()
      void ctx.close().catch(()=>{})
    }
    const unlock=()=>{
      if(ctx&&!closed&&ctx.state!=='running')void ctx.resume().catch(()=>{})
    }
    try{
      ctx=new (window.AudioContext||window.webkitAudioContext)()
      unlock()
      const prime=ctx.createBufferSource()
      prime.buffer=ctx.createBuffer(1,1,ctx.sampleRate)
      prime.connect(ctx.destination)
      prime.start()
    }catch{close();return}
    const buffer=preload(rpc).then(bytes=>{
      // decodeAudioData detaches the input, so keep the cached bytes intact.
      if(bytes&&!closed)return ctx.decodeAudioData(bytes.slice().buffer)
    }).catch(()=>null)
    function play(state,done){
      const finish=failed=>{
        if(closed)return
        close()
        done(failed)
      }
      const timeout=ms=>{
        clearTimeout(timer)
        timer=setTimeout(()=>finish(true),ms)
      }
      timeout(8000)
      void buffer.then(audio=>{
        if(closed)return
        if(!audio||audio.duration<2||audio.duration>11||!audio.getChannelData(0).some(x=>Math.abs(x)>0.01))return finish(true)
        source=ctx.createBufferSource()
        source.buffer=audio
        source.connect(ctx.destination)
        source.onended=()=>finish(false)
        const update=()=>{
          if(closed)return
          if(ctx.state!=='running')return state('blocked')
          if(!started){
            source.start()
            started=true
            timeout(15000)
          }
          state('playing')
        }
        ctx.onstatechange=update
        update()
        unlock()
      }).catch(()=>finish(true))
    }
    return {play,close,unlock}
  }
  function create({rpc,hear,info,status,refresh,ask}){
    void preload(rpc)
    let live,brief=true,last=''
    function close(message){
      const v=live
      if(!v)return
      live=null
      v.intro?.close()
      clearTimeout(v.restart)
      clearTimeout(v.watchdog)
      v.lock?.release().catch(()=>{})
      try{v.rec?.abort()}catch{}
      window.speechSynthesis?.cancel()
      status('')
      if(message)info(message)
      void v.entry.then(r=>rpc({op:'call',end:r.id})).then(refresh).catch(()=>{})
    }
    function resume(v){
      if(live!==v||v.busy||v.rec||v.speaking||v.paused)return
      if(document.hidden)return close()
      if(v.queue.length)return play(v)
      const rec=v.rec=new v.Recognition()
      rec.lang='ru-RU'
      rec.continuous=false
      rec.interimResults=false
      let text='',error
      rec.onstart=()=>{if(v===live)status('Слушаю')}
      rec.onresult=e=>{
        if(v!==live||rec!==v.rec)return
        text=Array.from(e.results).filter(r=>r.isFinal).map(r=>r[0].transcript).join(' ').trim()
      }
      rec.onerror=e=>{error=e.error}
      rec.onend=async()=>{
        if(v!==live||rec!==v.rec)return
        v.rec=null
        if(error&&!['no-speech','aborted'].includes(error))return close('Микрофон недоступен. Проверь разрешения на диктовку.')
        if(hang(text))return close('Звонок окончен. Поручения остаются в работе.')
        if(text&&!v.paused){
          status('Разбираю вопрос')
          v.busy=true
          try{
            const w=words(text)
            if(/^повтори( последнее| ответ)?$/.test(w))say(last||'Пока нет ответа')
            else if(/^(говори короче|коротко|говори подробнее)$/.test(w)){
              brief=w!=='говори подробнее'
              say(brief?'Буду отвечать коротко':'Буду отвечать подробнее')
            }else await hear(text,()=>live===v)
          }catch(e){if(v===live){info(e.message);say(e.message)}}
          finally{v.busy=false}
        }
        v.restart=setTimeout(()=>resume(v),300)
      }
      try{rec.start()}catch{close('Не удалось запустить диктовку. Можно продолжить текстом.')}
    }
    function play(v){
      if(live!==v||v.speaking||v.paused||v.busy||!v.queue.length)return
      if(v.rec){try{v.rec.stop()}catch{}return}
      const u=new SpeechSynthesisUtterance(v.queue.shift())
      const voice=window.speechSynthesis.getVoices().find(i=>i.localService&&/^ru/i.test(i.lang))
      if(voice)u.voice=voice
      u.lang='ru-RU'
      status('Говорю')
      v.speaking=u
      u.onend=()=>{
        if(live!==v||v.speaking!==u)return
        clearTimeout(v.watchdog)
        v.speaking=null
        v.restart=setTimeout(()=>resume(v),250)
      }
      u.onerror=()=>{if(live===v&&v.speaking===u)close('Озвучка недоступна. Ответы сохранены в журнале.')}
      v.watchdog=setTimeout(()=>{if(live===v&&v.speaking===u)close('Озвучка прервана.')},115000)
      window.speechSynthesis.speak(u)
    }
    function say(text){
      if(!live||!text)return
      last=String(text).replace(/https?:\/\/\S+|\x60{3}[\s\S]*?\x60{3}/g,' Подробности в чате. ').replace(/[*#_|\x60]/g,'').trim()
      const limit=brief?280:1100
      live.queue.push(last.length<=limit?last:last.slice(0,limit)+'… Полный ответ в чате.')
      play(live)
    }
    async function start(){
      if(live)return close('Звонок окончен.')
      const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition
      if(!Recognition||!window.speechSynthesis||!window.SpeechSynthesisUtterance)return info('Здесь недоступна диктовка браузера. Используй поле сообщения или прямой звонок.')
      if(window.harborCall?.active||document.hidden)return info('Сначала вернись в приложение и заверши прямой звонок.')
      const intro=prepareWelcome(rpc)
      let accepted
      try{
        accepted=ask?await ask():confirm('Начать звонок оркестратору? Диктовка и озвучка могут использовать сервисы устройства. Для отправки нужно подтвердить поручение. При сворачивании приложения разговор завершится.')
      }finally{if(!accepted||document.hidden||live)intro?.close()}
      if(!accepted||document.hidden||live)return
      window.harborMobile?.silence()
      const v=live={Recognition,entry:rpc({op:'call'}),queue:[]}
      status('Подключаю микрофон')
      v.entry.then(refresh).catch(()=>{if(live===v)close('Не удалось открыть журнал звонка.')})
      if(intro){
        v.speaking=v.intro=intro
        intro.play(state=>{
          v.blocked=state==='blocked'
          status(v.blocked?'Включите звук':'Говорю')
        },failed=>{
          v.speaking=v.intro=null
          if(failed)info('Не удалось воспроизвести приветствие.')
          setTimeout(()=>resume(v),failed?0:180)
        })
      }else resume(v)
      navigator.wakeLock?.request('screen').then(lock=>{if(live===v)v.lock=lock;else void lock.release()}).catch(()=>{})
    }
    function pause(){
      const v=live
      if(!v)return
      v.paused=!v.paused
      if(v.paused){
        v.intro?.close();v.intro=null
        v.speaking=null;v.queue.length=0
        v.rec?.abort();window.speechSynthesis.cancel()
        status('Микрофон выключен')
      }else resume(v)
    }
    function interrupt(){
      const v=live
      if(!v?.speaking)return
      if(v.intro&&v.blocked)return v.intro.unlock()
      v.intro?.close();v.intro=null
      v.speaking=null;v.queue.length=0
      window.speechSynthesis.cancel()
      resume(v)
    }
    return {start,say,close,pause,interrupt,get active(){return !!live}}
  }
  window.officeTalk={create,hang,greeting,prepareWelcome}
})()
