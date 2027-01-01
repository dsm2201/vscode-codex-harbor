'use strict'
const {sameFolder}=require('../lib/deskActivity')
class VoiceError extends Error {}
const fail=message=>{throw new VoiceError(message)}
const lost='Звонок завершён. Проверьте подключение к выбранному ПК.'
const upgrade='Для звонков обновите Harbor и Codex на выбранном ПК.'
// Never put the SDP, partial transcripts or call credentials in Chat.state(),
// the push feed, the shared request cache, or any of the browser slots.
class Voice {
  constructor(desk,getOffice=()=>null){
    this.desk=desk
    this.getOffice=getOffice
    this.used=new Set()
  }
  message(error){
    return error instanceof VoiceError?error.message:'Звонок недоступен. Проверьте соединение и версии Harbor и Codex.'
  }
  end(v=this.current){
    if(!v||this.current!==v)return
    this.current=null
    clearTimeout(v.timer)
    if(v.office){v.session?.stop();return}
    v.bridge.off('disconnect',v.lost)
    v.chat.voice=false
    v.chat.scheduleRelease()
    if(v.started&&v.bridge.connected&&v.generation===v.bridge.generation)
      void v.rpc('stop').catch(()=>{})
  }
  expire(v,ms){
    clearTimeout(v.timer)
    v.timer=setTimeout(()=>this.end(v),ms).unref()
  }
  remember(callId){
    this.used.add(callId)
    if(this.used.size>256)this.used.delete(this.used.values().next().value)
  }
  async orchestrate(p,token,device,valid,signal){
    if(p.host!==undefined||p.threadId!==undefined||p.cwd!==undefined)fail(lost)
    const office=this.getOffice()
    if(!office)fail('Для оркестратора нужен доверенный мобильный вход. Запустите Harbor.')
    this.remember(p.callId)
    const v=this.current={office:true,token,device,callId:p.callId}
    const allowed=()=>this.current===v&&valid()
    const cancel=()=>this.end(v)
    signal.addEventListener('abort',cancel,{once:true})
    this.expire(v,32000)
    try{
      const {OfficeVoice}=require('../lib/officeVoice')
      // An accepted final transcript can finish saving after hangup, but
      // only while the original trusted session and office are still valid.
      v.session=new OfficeVoice(office,device,allowed,undefined,valid)
      const result=await v.session.start(p)
      if(!allowed()||signal.aborted||!result?.sdp)fail(lost)
      v.live=true
      this.expire(v,11500)
      return {sdp:result.sdp}
    }catch(error){
      this.end(v)
      if(error instanceof VoiceError)throw error
      fail('Не удалось открыть голос Codex. Проверьте профиль и версию Codex или выберите «Диктовка и озвучка браузера» в настройках ответа.')
    }finally{signal.removeEventListener('abort',cancel)}
  }
  async request(p,token,device,valid,signal){
    const {op,host,threadId,callId}=p
    const old=this.current
    if(!device||!token||!valid()||signal.aborted||typeof callId!=='string'||!/^[a-f0-9-]{36}$/i.test(callId))fail(lost)
    if(op==='stop'||op==='pulse'){
      if(!old||old.token!==token||old.device!==device||old.callId!==callId||old.host!==host||old.threadId!==threadId||
        !!old.office!==(p.office===true))fail(lost)
      if(op==='stop'){this.end(old);return {stopped:true}}
      if(!old.live)fail(lost)
      try{
        const r=old.office?old.session.pulse(p.map===true,p.busy===true):await old.rpc('pulse')
        if(r?.ended&&old===this.current&&valid()){this.end(old);return {ended:true}}
        if(old!==this.current||!valid()||!r.live)fail(lost)
        this.expire(old,11500)
        if(old.office)return r
        old.chat.touched=Date.now()
        const graph=p.map===true?old.map?.project(r.user,valid):undefined
        return {live:true,user:r.user,assistant:r.assistant,last:r.last,activity:r.activity,graph,
          working:!!old.chat.turnId,pending:old.chat.pending.size>0}
      }catch(e){this.end(old);throw e}
    }
    if(old)fail('Уже идёт звонок. Сначала завершите его.')
    if(op!=='start'||this.used.has(callId)||typeof p.sdp!=='string'||p.sdp.length>65536)fail(lost)
    if(p.office===true)return this.orchestrate(p,token,device,valid,signal)
    const h=this.desk.hosts.get(host),chat=h?.chats.get(threadId)
    if(!h?.spec.durable)fail(upgrade)
    if(!chat||!chat.bridge.connected||chat.sending||chat.pending.size||chat.queued||!sameFolder(p.cwd,chat.meta.cwd))
      fail('Проверьте выбранный чат и завершите ожидающие действия.')
    this.remember(callId)
    const bridge=chat.bridge
    const v=this.current={host,threadId,callId,token,device,chat,bridge,generation:bridge.generation}
    try{
      const office=this.getOffice()
      if(office)v.map=new (require('../lib/callGraph').CallGraph)(office,{direct:{host,threadId,cwd:p.cwd},knowledge:true})
    }catch{} // A direct call is independent of knowledge or dispatcher readiness.
    v.lost=()=>this.end(v)
    const ensure=()=>{
      if(v!==this.current||signal.aborted||!valid()||!bridge.connected||v.generation!==bridge.generation||
         !sameFolder(p.cwd,chat.meta.cwd))fail(lost)
    }
    v.rpc=async(op,options={})=>{
      const r=await bridge.call('handoff/voice',{threadId,callId,op,cwd:p.cwd,...options},op==='start'?23000:5500)
      if(typeof r?.error==='string')fail(r.error.slice(0,200))
      if(!r)fail(upgrade)
      return r
    }
    chat.voice=true
    clearTimeout(chat.releaseTimer)
    bridge.once('disconnect',v.lost)
    signal.addEventListener('abort',v.lost,{once:true})
    this.expire(v,32000)
    try{
      if(chat.releasing)await chat.releasing
      ensure()
      if(!chat.owned)await chat.attach()
      else{
        const {thread}=await bridge.call('thread/read',{threadId,includeTurns:false},5500)
        if(thread?.id!==threadId||thread.archived||!sameFolder(thread.cwd,p.cwd))
          fail('Папка чата изменилась. Откройте его заново.')
      }
      ensure()
      if((await v.rpc('check')).voice!==1)fail(upgrade)
      ensure()
      v.started=true
      const result=await v.rpc('start',{sdp:p.sdp})
      ensure()
      if(!result.sdp)fail(lost)
      v.live=true
      this.expire(v,11500)
      return {sdp:result.sdp}
    }catch(error){
      this.end(v)
      if(error.unsupported)fail(upgrade)
      throw error
    }finally{
      signal.removeEventListener('abort',v.lost)
      if(this.current!==v)chat.scheduleRelease()
    }
  }
}
module.exports={Voice}
