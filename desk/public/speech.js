'use strict'
;(()=>{
// Speech is a local view of a completed reply. Never turn a feed update
// into a new request, or reconstruct playback from history.
const modes={off:'Выключена',dictation:'После диктовки',always:'Всегда'}
function chunks(text){
  const lines=[]
  let fence
  for(const raw of text.split(/\r?\n/)){
    const line=raw.replace(/^\s*(?:>\s*)+/,'')
    const marker=line.match(/^\s*(\x60{3,}|~{3,})(.*)$/)
    if(fence){
      if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=null
    }else if(marker)fence=marker[1]
    else if(!/^(?: {4}|\t)/.test(line))lines.push(line)
  }
  const plain=lines.join('\n').replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g,' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,' ').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
    .replace(/https?:\/\/\S+/gi,' ').replace(/^[ \t]*[-+#]+[ \t]+/gm,'')
    .replace(/[*_\x60|~]/g,'').replace(/\s+/g,' ').trim()
  // Keep short sentences together and split long tokens without dropping
  // the start of a word or cutting a surrogate pair in half.
  const parts=[]
  let part=''
  for(const word of plain.split(' ')){
    if(part&&part.length+word.length>=190){parts.push(part);part=''}
    if(part)part+=' '
    for(const ch of word){
      if(part.length+ch.length>190){parts.push(part);part=''}
      part+=ch
    }
    if(part.length>100&&/[.!?…]$/.test(part)){parts.push(part);part=''}
  }
  if(part)parts.push(part)
  return parts
}

function create({initial,save,notify,update,recording}){
  const synth=window.speechSynthesis
  const available=!!(synth&&window.SpeechSynthesisUtterance)
  let mode=available&&Object.hasOwn(modes,initial)?initial:'off'
  let playing=null,generation=0,network=false
  const voice=()=>{
    try{return synth?.getVoices().find(v=>v.localService&&/^ru(?:-|_|$)/i.test(v.lang))}catch{}
  }
  if(available)voice() // Some browsers load their list only after the first request.
  function stop(cancel=true){
    generation++
    if(!playing)return
    const previous=playing
    playing=null
    clearTimeout(previous.timer)
    previous.button.removeAttribute('aria-pressed')
    update(mode,false)
    if(cancel)try{synth.cancel()}catch{}
  }
  function configure(value){
    if(!available||!Object.hasOwn(modes,value))return
    stop()
    mode=value
    if(mode==='off')network=false
    save(mode)
    update(mode,false)
  }
  function play(button,text,manual=false){
    const toggle=button===playing?.button
    stop()
    if(!button?.isConnected||!available||document.hidden||recording()||(toggle&&manual))return
    const parts=chunks(text)
    if(!parts.length){
      if(manual)notify('В ответе нет текста для озвучки.')
      return
    }
    const local=voice()
    if(!local&&!network){
      if(!manual)return notify('Нет русского голоса на устройстве. Открой настройки озвучки или нажми динамик у ответа.')
      if(!confirm('На устройстве не найден русский голос. Браузер может передать текст службе синтеза речи. Прочитать один раз?'))return
    }
    const job=playing={button}
    button.setAttribute('aria-pressed','true')
    update(mode,true)
    let index=0
    function failed(){
      if(playing!==job)return
      stop()
      notify('Браузер не запустил озвучку. Проверь голос в настройках или нажми динамик у ответа.')
    }
    function next(){
      if(playing!==job)return
      if(index===parts.length||!button.isConnected||document.hidden||recording())return stop(false)
      try{
        const u=job.utterance=new SpeechSynthesisUtterance(parts[index++])
        u.lang='ru-RU'
        if(local)u.voice=local
        // A browser can decline autoplay without dispatching an error.
        // Never retry speech automatically after a timeout.
        job.timer=setTimeout(()=>{if(!synth.speaking)failed()},12000)
        u.onstart=()=>{if(job.utterance===u)clearTimeout(job.timer)}
        u.onend=()=>{
          if(job.utterance!==u)return
          clearTimeout(job.timer)
          next()
        }
        u.onerror=()=>{if(job.utterance===u)failed()}
        synth.speak(u)
      }catch{failed()}
    }
    next()
  }

  // Each visible chat has its own receipts. A watch can finish before the
  // acknowledgement, including for a short response to a spoken correction.
  function track(){
    const queued=new Set()
    let turn,pending
    function sent(request,id){
      if(mode!=='dictation')return
      pending=request.then(result=>{
        if(result?.turnId)turn=result.turnId
        if(result?.queued){
          queued.add(id)
          if(queued.size>64)queued.delete(queued.values().next().value)
        }
      })
    }
    function selected(slot){
      return slot.connected&&!slot.c.node.hidden&&slot.c.node.classList.contains('hd-active')&&
        !document.hidden&&!recording()&&!document.querySelector('dialog[open]')
    }
    async function changed(slot,previous){
      const reply=slot.state.lastReply
      if(!previous||!reply||previous.lastReply?.turnId===reply.turnId||mode==='off'||!selected(slot))return
      const stamp=generation,epoch=slot.epoch
      if(mode==='dictation'){
        if(pending)await pending
        let dictated=turn===reply.turnId
        if(dictated)turn=null
        for(const id of reply.receipts||[])if(queued.delete(id))dictated=true
        if(!dictated||stamp!==generation||epoch!==slot.epoch||!selected(slot))return
      }
      const entry=slot.nodes.get(reply.key)
      if(entry?.role!=='assistant'||(entry.phase&&entry.phase!=='final_answer'))return
      play(entry.node.querySelector('.hd-who .phone-tool'),entry.text)
    }
    return {sent,changed}
  }
  return {available,configure,play,stop,track,voice,get mode(){return mode},get playing(){return !!playing},
    get network(){return network},set network(allow){stop();network=allow}}
}
window.harborSpeech={create,modes}
})()
