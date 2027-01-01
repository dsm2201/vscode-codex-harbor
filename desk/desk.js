'use strict'
const {randomUUID}=require('node:crypto')
const {EventEmitter}=require('node:events')
const {Bridge}=require('./connections')
const {sameFolder,usagePercent}=require('../lib/deskActivity')
const {metadata,messages,squash,question,decision,displayItem,trim,rpcError}=require('./protocol')

const access={sandbox:'workspace-write',approvalPolicy:'on-request'}
const validId=s=>typeof s==='string'&&s.length>0&&s.length<160
const bad=message=>{throw Error(message)}
function userInput(p){
  if(typeof p.text!=='string'||p.text.length>24000)bad('Введите сообщение до 24 000 символов.')
  const images=p.images??[]
  if(!Array.isArray(images)||images.length>3)bad('Можно приложить до трёх фотографий.')
  const input=p.text.trim()?[{type:'text',text:p.text.trim(),text_elements:[]}]:[]
  for(const url of images){
    if(typeof url!=='string'||url.length>1200000||!/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(url))
      bad('Приложите фотографию в формате JPEG.')
    const data=Buffer.from(url.slice(23),'base64')
    if(data.length<16||data.at(-2)!==255||data.at(-1)!==217)bad('Фотография повреждена.')
    input.push({type:'image',url})
  }
  if(!input.length)bad('Введите сообщение до 24 000 символов.')
  return input
}
const revision=()=>randomUUID()
const verify=(t,id)=>{if(!t||t.id!==id)bad('Codex вернул другой чат. Отправка отменена.');return t}

// A patch only applies to one exact revision. An old client, a missed
// response, or a lagging second viewer always gets a complete snapshot.
function compactState(state,previous,since){
  if(!previous||previous.rev!==since)return state
  let keep=0,append=''
  const before=previous.messages,after=state.messages
  while(keep<before.length&&keep<after.length){
    const a=before[keep],b=after[keep]
    if(a.key!==b.key||a.role!==b.role||a.kind!==b.kind||a.phase!==b.phase||a.count!==b.count)break
    if(a.text!==b.text){
      if(b.role==='assistant'&&b.text.startsWith(a.text)){
        append=b.text.slice(a.text.length)
        keep++
      }
      break
    }
    keep++
  }
  return keep?{...state,base:since,keep,append,messages:after.slice(keep)}:state
}

class Chat {
  constructor(host,meta){
    this.host=host
    this.bridge=host.bridge
    this.meta=meta
    this.id=meta.id
    this.rev=revision()
    this.stored=[]
    this.stream=[]
    this.waiters=new EventEmitter()
    this.waiters.setMaxListeners(80)
    this.pending=new Map()
    this.turnId=null
    this.warning=''
    this.owned=false
    this.queued=0
    this.lastRead=0
    this.changedAt=0
    this.touched=Date.now()
    this.closedTurns=new Set()
    this.queueClients=new Map()
    this.answer=null
    this.lastReply=null
    this.epoch=0
  }
  signal(){
    this.rev=revision()
    this.waiters.emit('change')
  }
  disconnect(){
    this.epoch++
    if(this.turnId)this.lostTurn=this.turnId
    if(this.turnId||this.sending||this.pending.size)this.warning='Связь прервалась. Проверьте историю. Повторной отправки не было.'
    this.owned=false
    this.subscribed=undefined
    this.snapshot=null
    this.answer=null
    this.activity=''
    this.turnId=null
    this.pending.clear()
    this.lastRead=0
    this.signature=null
    this.contextPercent=undefined
    clearTimeout(this.releaseTimer)
    this.signal()
  }
  state(){
    // History can include a partial item from the still-running turn.
    // Its continuation occupies the original position, even after reconnect.
    const items=new Map()
    for(const entry of this.stored)items.set(entry.key,entry)
    for(const entry of this.stream)items.set(entry.key,entry)
    const visible=squash(items.values())
    return {rev:this.rev,meta:this.meta,contextPercent:this.contextPercent,online:this.bridge.connected,owned:this.owned,turnId:this.turnId,
      warning:this.warning,queued:this.queued,activity:this.activity||'',older:this.older||null,
      messages:visible.slice(-240),lastReply:this.lastReply,pending:Array.from(this.pending.values(),p=>p.meta),
      seenAt:this.lastRead,changedAt:this.changedAt,observed:this.observed||false}
  }
  async wait(since,signal,compact=false){
    this.touched=Date.now()
    if(this.rev===since&&!signal?.aborted){
      await new Promise(resolve=>{
        const finish=()=>{clearTimeout(timer);this.waiters.off('change',finish);signal?.removeEventListener('abort',finish);resolve()}
        const timer=setTimeout(finish,4200)
        this.waiters.once('change',finish)
        signal?.addEventListener('abort',finish,{once:true})
      })
    }
    if(this.rev===since)return {same:true,seenAt:this.lastRead}
    const state=this.state()
    if(!compact)return state
    const result=compactState(state,this.snapshot,since)
    this.snapshot={rev:state.rev,messages:state.messages}
    return result
  }
  async page(cursor){
    const params={threadId:this.id,limit:cursor?5:3,itemsView:'summary',sortDirection:'desc',deferImages:true}
    if(cursor)params.cursor=cursor
    const page=await this.bridge.call('thread/turns/list',params)
    const turns=page.data||[]
    const log=require('../lib/callLog')
    const shown=log.project(turns,page.harborCalls,!cursor).reverse().flatMap(t=>messages(t))
    if(!cursor)for(const e of page.harborCalls||[]){
      if(!turns.length||!page.nextCursor&&!shown.some(m=>m.key==='call/harbor-call-'+e.id))
        shown.push({key:'call/harbor-call-'+e.id,role:'call',text:log.describe(e)})
    }
    return {messages:shown,older:page.nextCursor||null,latest:turns[0]}
  }
  async refresh(force=false,hard=false){
    if(this.loading){
      if(!hard||this.loadingHard)return this.loading
      await this.loading.catch(()=>{})
      return this.refresh(true,true)
    }
    if(this.sending||(!hard&&(this.turnId||this.owned||this.pending.size)))return
    const age=Date.now()-this.lastRead
    if(!hard&&age<(force?1000:this.observed?3900:8200))return
    const stamp=this.epoch,rev=this.rev
    const stale=()=>this.epoch!==stamp||this.rev!==rev||this.sending||(!hard&&this.owned)
    this.loadingHard=hard
    this.loading=(async()=>{
      // Some rollouts still inline megabytes of images even with deferImages.
      // Poll only the latest turn header on an idle thread.
      let sameHead=false
      // A completed head may keep its id and timestamp while its text is
      // replaced. Even an idle viewer periodically re-reads the actual page.
      if(!hard&&this.signature&&this.head&&Date.now()-this.pageRead<60000){
        const probe=await this.bridge.call('thread/turns/list',{threadId:this.id,itemsView:'notLoaded',limit:1,sortDirection:'desc'})
        if(stale())return
        const now=probe.data?.[0]
        sameHead=!!now&&now.id===this.head.id&&now.status===this.head.status&&now.completedAt===this.head.completedAt
        if(sameHead&&(!this.observed||Date.now()<this.nextFull)){
          this.lastRead=Date.now()
          if(this.queued>0)await this.readQueue()
          return
        }
      }
      const page=sameHead?{latest:this.head,messages:this.stored,older:this.older}:await this.page()
      const latest=page.latest
      // A legacy rollout viewed from another process can be reported as
      // "interrupted" even while its writer is still working.
      const unfinished=latest&&['inProgress','interrupted'].includes(latest.status)
      let history=page.messages
      if(unfinished){
        const full=await this.bridge.call('thread/turns/list',{threadId:this.id,itemsView:'full',deferImages:true,sortDirection:'desc',limit:1})
        const last=full.data?.[0]
        if(last&&last.id===latest.id){
          history=history.filter(m=>!m.key.startsWith(last.id+'/')).concat(messages(last,true))
          const bytes=JSON.stringify(last).length
          this.nextFull=Date.now()+(bytes>4000000?30000:bytes>750000?12000:3400)
        }
      }
      if(stale())return
      this.lastRead=Date.now()
      if(!sameHead)this.pageRead=this.lastRead
      this.head=latest?{id:latest.id,status:latest.status,completedAt:latest.completedAt}:null
      const signature=JSON.stringify([history,latest?.status,page.older])
      const changed=signature!==this.signature
      if(changed){
        if(this.signature)this.changedAt=this.lastRead
        this.signature=signature
        this.observed=!!unfinished&&!this.turnId
        this.stored=history
        // A live stream may be ahead of the persisted page. Never drop its
        // newer fragments or let a stale fragment hide a longer server item.
        this.stream=this.turnId?this.stream.filter(m=>{
          if(!m.key.startsWith(this.turnId+'/'))return false
          const saved=history.find(x=>x.key===m.key)
          return !saved||!saved.text.startsWith(m.text)
        }):[]
        this.older=page.older
        if(!this.turnId)this.activity=latest?.status==='failed'?'Последний запрос завершился с ошибкой.':''
        this.signal()
      }
      if(this.queued>0||force)await this.readQueue().catch(()=>{})
    })().finally(()=>{this.loading=null})
    return this.loading
  }
  async readQueue(){
    const r=await this.bridge.call('thread/queue/list',{threadId:this.id,limit:30})
    const count=r.data?.length||0
    if(count!==this.queued){
      this.queued=count
      this.signal()
    }
    return r.data||[]
  }
  async queueItems(){
    return (await this.readQueue()).map(job=>({
      id:job.id,text:displayItem({type:'userMessage',content:job.input},'queue',0).text
    }))
  }
  async cancelQueued(id){
    if(!validId(id)||!(await this.readQueue()).some(job=>job.id===id))bad('Этого сообщения уже нет в очереди.')
    const r=await this.bridge.call('thread/queue/delete',{threadId:this.id,queuedSubmissionId:id})
    await this.readQueue().catch(()=>{})
    if(!r.deleted)bad('Сообщение уже принято или убрано из очереди.')
    return {deleted:true}
  }
  async attach(){
    if(this.owned)return
    const b=this.bridge
    const original=verify((await b.call('thread/read',{threadId:this.id,includeTurns:false})).thread,this.id)
    if(!sameFolder(original.cwd,this.meta.cwd))bad('Папка чата изменилась. Откройте его заново.')
    const result=await b.call('thread/resume',{threadId:this.id,excludeTurns:true,...(this.host.spec.durable?{}:access)},60000)
    const t=verify(result.thread,this.id)
    if(!sameFolder(t.cwd,this.meta.cwd)||t.status?.type==='active'||t.canAcceptDirectInput===false){
      await b.call('thread/unsubscribe',{threadId:this.id}).catch(()=>{})
      bad('Начать новый запрос сейчас нельзя. Обновите диалог.')
    }
    this.meta=metadata(t)
    this.owned=true
  }
  scheduleRelease(){
    clearTimeout(this.releaseTimer)
    if(!this.owned||this.turnId||this.pending.size||this.voice)return
    this.releaseTimer=setTimeout(()=>this.release().catch(()=>{}),4500)
    this.releaseTimer.unref()
  }
  async release(){
    if(this.releasing)return this.releasing
    if(this.voice||this.turnId||this.sending||this.pending.size||(!this.owned&&this.subscribed==null))return
    const epoch=this.epoch
    this.releasing=this.bridge.call('thread/unsubscribe',{threadId:this.id}).then(()=>{
      if(this.epoch!==epoch)return
      this.subscribed=undefined
      if(this.turnId||this.pending.size)return
      this.owned=false
      this.lastRead=0
      this.signal()
    }).finally(()=>{this.releasing=null})
    return this.releasing
  }
  async column(){
    const b=this.bridge,g=b.generation
    const data=this.host.spec.durable
      ?await b.call('handoff/column',{threadId:this.id},30000)
      :{profile:await require('../lib/deskStatus').status((method,args)=>b.call(method,args))}
    if(g!==b.generation||!b.connected)bad('Соединение изменилось.')
    const {label,plan,models,windows,at}=data.profile
    return {label,plan,models,windows,at,next:data.next,model:data.model||this.meta.model,effort:data.effort,
      contextPercent:this.contextPercent??data.contextPercent}
  }
  async input(p){
    if(this.sending)bad('Предыдущая отправка ещё не подтверждена.')
    const input=userInput(p)
    if(!sameFolder(p.cwd,this.meta.cwd))bad('Папка проекта изменилась. Сначала обновите чат.')
    if(this.releasing)await this.releasing
    if(this.sending)bad('Предыдущая отправка ещё не подтверждена.')
    if(this.pending.size)bad('Сначала ответьте на запрос Codex.')
    const params={threadId:this.id,input,clientUserMessageId:p.nonce}
    const b=this.bridge
    const generation=b.generation
    const ensure=()=>{if(generation!==b.generation||!b.connected)bad('Подключение сменилось. Проверьте чат.')}
    this.sending=true
    this.warning=''
    this.epoch++
    clearTimeout(this.releaseTimer)
    try{
      ensure()
      // Extra fence for delegated messages, created in-process only.
      if(typeof p.beforeSubmit==='function'){await p.beforeSubmit();ensure()}
      if(p.action==='queue'){
        // A queued message has no turn id yet. Track only Desk receipts, not
        // message text or other clients' identifiers. Events may precede the ACK.
        this.queueClients.set(p.nonce,null)
        if(this.queueClients.size>64)this.queueClients.delete(this.queueClients.keys().next().value)
        try{
          const result=await b.call('thread/queue/add',params)
          if(!result.queuedSubmission?.id)bad('Проверьте очередь Codex перед повтором.')
        }catch(error){this.queueClients.delete(p.nonce);throw error}
        await this.readQueue().catch(()=>{this.queued++})
        return {queued:true}
      }
      if(p.action==='steer'){
        if(!this.turnId||!this.owned||p.expectedTurnId!==this.turnId)bad('Ответ уже сменился. Проверьте чат перед отправкой.')
        const result=await b.call('turn/steer',{...params,expectedTurnId:this.turnId})
        if(result.turnId!==p.expectedTurnId)bad('Проверьте, как Codex принял уточнение.')
        return {accepted:true,turnId:result.turnId}
      }else{
        if(this.turnId||p.expectedTurnId)bad('Codex уже работает. Используйте уточнение или очередь.')
        let selection
        if(p.choice!=null){
          const info=await this.column()
          ensure()
          selection=require('../lib/modelPolicy').choose(info.models,input,p.choice)
          params.model=selection.model
          params.effort=selection.effort
        }
        await this.attach()
        ensure()
        if(this.turnId||this.pending.size)bad('Задача уже выполняется. Обновите чат.')
        if(typeof p.beforeSubmit==='function'){
          await p.beforeSubmit()
          ensure()
          if(this.turnId||this.pending.size)bad('Чат уже занят.')
        }
        const result=await b.call('turn/start',this.host.spec.durable?params:{...params,approvalPolicy:'on-request'},65000)
        if(!result.turn?.id)bad('Проверьте состояние чата перед повтором.')
        if(!this.closedTurns.has(result.turn.id))this.begin(result.turn.id)
        return {accepted:true,turnId:result.turn.id,...(selection?.auto?{selection}:{})}
      }
    }finally{
      this.sending=false
      this.scheduleRelease()
      this.signal()
    }
  }
  begin(id){
    if(this.closedTurns.has(id)||this.turnId===id)return
    if(this.lostTurn===id)this.warning=''
    this.lostTurn=undefined
    this.turnId=id
    this.owned=true
    this.observed=false
    this.activity='Codex работает'
    this.changedAt=Date.now()
    this.signal()
  }
  reply(p){
    const req=this.pending.get(p.token)
    if(!req||req.generation!==this.bridge.generation)bad('Запрос уже закрыт или соединение сменилось.')
    const result=decision(req,p)
    this.bridge.write({id:req.rpcId,result})
    this.pending.delete(p.token)
    this.signal()
    return {answered:true}
  }
  onMessage(m){
    const p=m.params||{},method=m.method
    if(method==='handoff/callMark'&&p.event){
      this.stream.push({key:'call/harbor-call-'+p.event.id,role:'call',text:require('../lib/callLog').describe(p.event)})
      this.signature=null
      this.signal()
      return true
    }
    if(m.id!==undefined){
      if(!this.owned&&!this.sending&&!this.host.spec.durable)return false
      if(p.turnId&&this.closedTurns.has(p.turnId))return false
      const request=question(m,this.turnId)
      if(!request)return false
      if(method==='item/fileChange/requestApproval'){
        const change=this.stream.find(item=>item.key===p.turnId+'/'+p.itemId)
        if(change?.text.startsWith('Файлы · ')){
          request.meta.details=[change.text,request.meta.details].filter(Boolean).join('\n')
          request.meta.allow=request.meta.details.length<=10000
        }
      }
      request.generation=this.bridge.generation
      const first=!this.pending.size
      this.pending.set(request.meta.token,request)
      if(first)this.host.notify?.(this.id,'question')
      this.signal()
      return true
    }
    if(method==='thread/tokenUsage/updated'){
      const percent=usagePercent(p.tokenUsage)
      if(percent!==undefined&&(!this.turnId||!p.turnId||this.turnId===p.turnId)){
        this.contextPercent=percent
        this.signal()
      }
    }else if(method==='thread/compacted'){
      this.contextPercent=undefined
      this.signal()
    }else if(method==='thread/closed'||method==='thread/archived'){
      this.owned=false
      this.subscribed=undefined
      this.turnId=null
      this.pending.clear()
      this.activity=''
      this.lastRead=0
      this.signature=null
      clearTimeout(this.releaseTimer)
      this.signal()
    }else if(method==='serverRequest/resolved'){
      for(const [k,q] of this.pending)if(q.rpcId===p.requestId)this.pending.delete(k)
      this.signal()
    }else if(method==='turn/started'&&p.turn?.id&&(this.owned||this.sending||this.host.spec.durable))this.begin(p.turn.id)
    else if(method==='turn/completed'&&p.turn?.id){
      const t=p.turn
      const fresh=!this.closedTurns.has(t.id)
      const active=this.turnId===t.id&&fresh
      if(this.closedTurns.size>=256)this.closedTurns.delete(this.closedTurns.values().next().value)
      this.closedTurns.add(t.id)
      if(this.turnId&&this.turnId!==t.id)return true
      if(fresh)this.terminal={id:t.id,status:t.status}
      // Publish the terminal batch only after lastReply and queue receipts match.
      for(const item of t.items||[])this.put(item,t.id,true,true)
      // Only a live, successful completion can publish a reply. Reading history,
      // starting the next turn or polling between streamed fragments cannot.
      const receipts=[]
      for(const [client,turn] of this.queueClients)if(turn===t.id){
        receipts.push(client)
        this.queueClients.delete(client)
      }
      if(fresh&&t.status==='completed'&&!t.error&&this.answer?.turnId===t.id){
        this.lastReply=this.answer
        if(receipts.length)this.lastReply.receipts=receipts
      }
      this.answer=null
      this.turnId=null
      this.activity=t.status==='completed'?'Готово':t.status==='failed'?'Ошибка':'Остановлено'
      if(active&&['completed','failed'].includes(t.status))this.host.notify?.(this.id,t.status==='failed'?'failed':'done')
      if(t.error)this.warning=rpcError(t.error).message
      for(const [k,q] of this.pending)if(!q.meta.turnId||q.meta.turnId===t.id)this.pending.delete(k)
      this.changedAt=Date.now()
      this.signature=null
      this.scheduleRelease()
      this.signal()
    }else if(method==='item/agentMessage/delta'){
      if(this.closedTurns.has(p.turnId))return true
      const key=p.turnId+'/'+p.itemId
      const old=this.stream.find(i=>i.key===key)
      if(old)old.text=trim(old.text+p.delta,52000)
      else{
        const saved=this.stored.find(i=>i.key===key&&i.role==='assistant')
        this.stream.push({...saved,role:'assistant',key,text:trim((saved?.text||'')+p.delta,52000)})
      }
      this.signal()
    }else if((method==='item/started'||method==='item/completed')&&p.item){
      this.put(p.item,p.turnId,method==='item/completed')
    }else if(method==='error'&&!p.willRetry){
      this.warning=rpcError(p.error).message
      this.signal()
    }else if(method.startsWith('thread/queue/')){
      this.readQueue().catch(()=>{})
    }
    return true
  }
  put(item,turnId,complete=false,batch=false){
    if(item.type==='userMessage'&&this.queueClients.has(item.clientId))this.queueClients.set(item.clientId,turnId)
    const next=displayItem(item,turnId,this.stream.length)
    if(!next||(!next.text&&next.role!=='assistant'))return
    // Older providers omit phase. For those, require a completed message.
    if(item.type==='agentMessage'&&!item.delivery&&
        (item.phase==='final_answer'||(!item.phase&&complete&&item.text))){
      this.answer={turnId,key:next.key}
    }
    const i=this.stream.findIndex(o=>o.key===next.key)
    if(i===-1){
      const saved=!next.text&&this.stored.find(o=>o.key===next.key&&o.role===next.role)
      this.stream.push(saved?{...saved}:next)
    }
    else if(next.text)this.stream[i]=next
    if(this.stream.length>500)this.stream.splice(0,100)
    if(!batch)this.signal()
  }
}

class Host {
  constructor(spec,bridge=new Bridge(spec)){
    this.spec=spec
    this.bridge=bridge
    this.known=new Map()
    this.chats=new Map()
    this.touched=Date.now()
    bridge.on('disconnect',()=>{for(const t of this.chats.values())t.disconnect()})
    bridge.on('message',m=>{
      const id=m.params?.threadId||m.params?.thread?.id
      const chat=this.chats.get(id)
      if(chat?.onMessage(m)||m.id===undefined||spec.durable)return
      bridge.write({id:m.id,error:{code:-32601,message:'Unsupported client request'}})
    })
  }
  async specialists(cursor,profile){
    await this.bridge.open()
    const gen=this.bridge.generation
    const r=await this.bridge.call('handoff/specialists',{cursor,profile},16000)
    if(this.bridge.generation!==gen||!this.bridge.connected)bad('Подключение сменилось.')
    return r
  }
  async list(p){
    await this.bridge.open(!!p.force)
    const params={limit:45,archived:false,sourceKinds:['cli','vscode','appServer']}
    if(p.cursor)params.cursor=trim(p.cursor,4096)
    if(p.search)params.searchTerm=trim(p.search,160)
    const r=await this.bridge.call('thread/list',params)
    const data=r.data.map(metadata)
    for(const t of data)this.known.set(t.id,t)
    return {data,next:r.nextCursor||null}
  }
  async chat(id){
    if(!validId(id))bad('Выберите чат.')
    await this.bridge.open()
    if(!this.chats.has(id)){
      const t=verify((await this.bridge.call('thread/read',{threadId:id,includeTurns:false})).thread,id)
      if(!this.chats.has(id))this.chats.set(id,new Chat(this,metadata(t)))
    }
    const chat=this.chats.get(id)
    chat.touched=Date.now()
    return chat
  }
  async create(p){
    const source=this.known.get(p.base)
    if(!sameFolder(source?.cwd,p.cwd))bad('Выберите существующий проект в списке этого компьютера.')
    await this.bridge.open()
    const result=await this.bridge.call('thread/start',{cwd:source.cwd,...(this.spec.durable?{}:access)},60000)
    const meta=metadata(result.thread)
    if(!sameFolder(meta.cwd,source.cwd))bad('Проверьте рабочую папку нового чата.')
    this.known.set(meta.id,meta)
    const chat=new Chat(this,meta)
    chat.owned=true
    this.chats.set(meta.id,chat)
    return meta
  }
}

class Desk {
  constructor(specs,makeHost=spec=>new Host(spec)){
    this.hosts=new Map(specs.map(s=>[s.id,makeHost(s)]))
    this.requests=new Map()
  }
  async perform(p,signal){
    if(p.action==='bootstrap')return {hosts:[...this.hosts.values()].map(({spec:s})=>({id:s.id,name:s.name,local:s.local}))}
    if(p.action==='activity'){
      const tasks=[]
      for(const h of this.hosts.values())for(const t of h.chats.values()){
        if(t.turnId||t.sending||t.pending.size)tasks.push({
          host:h.spec.id,id:t.id,title:t.meta.title,pending:t.pending.size
        })
      }
      return {tasks}
    }
    const host=this.hosts.get(p.host)
    if(!host)bad('Неизвестный компьютер.')
    host.touched=Date.now()
    if(p.action==='checkChat'){
      const chat=await host.chat(p.threadId)
      const t=verify((await host.bridge.call('thread/read',{threadId:chat.id,includeTurns:false})).thread,chat.id)
      if(t.ephemeral||t.archived||t.cwd!==chat.meta.cwd)bad('Чат недоступен или перемещён.')
      return {title:chat.meta.title}
    }
    if(p.action==='exchange'){
      if(!host.spec.durable)bad('Для обмена обновите Harbor на этом ПК.')
      const chat=await host.chat(p.threadId)
      const generation=host.bridge.generation
      if(p.op==='begin'||p.op==='list')verify((await host.bridge.call('thread/read',{threadId:chat.id,includeTurns:false})).thread,chat.id)
      if(signal?.aborted||generation!==host.bridge.generation)bad('Откройте обмен заново.')
      const {op,name,bytes,digest,part,offset,token}=p
      return host.bridge.call('handoff/exchange',{threadId:chat.id,op,name,bytes,digest,part,offset,token},20000)
    }
    if(p.action==='overview'){
      if(!host.spec.durable)bad('Для вкладок обновите Harbor на этом ПК.')
      await host.bridge.open()
      const {tabs,events,unsaved}=await host.bridge.call('handoff/overview',{},7000)
      const title=t=>t.title||host.known.get(t.id)?.title||host.chats.get(t.id)?.meta.title
      const label=t=>({...t,title:title(t)||'Чат · '+t.id.slice(-6)})
      return {tabs:tabs.map(label),events:events.map(label),unsaved}
    }
    if(p.action==='list')return host.list(p)
    if(p.action==='column'){
      const chat=host.chats.get(p.threadId)
      if(!chat||!host.bridge.connected)bad('Откройте чат.')
      return chat.column()
    }
    if(p.action==='watch'){
      const chat=await host.chat(p.threadId)
      if(chat.releasing)await chat.releasing
      const hard=p.force===true
      const verifyTurn=host.spec.durable&&chat.turnId&&Date.now()-(chat.checkedTurn||0)>20000
      if(host.spec.durable&&(hard||verifyTurn)&&chat.subscribed===host.bridge.generation){
        const generation=host.bridge.generation,current=chat.turnId
        const info=await host.bridge.call('handoff/attach',{threadId:chat.id})
        if(generation!==host.bridge.generation||info?.protocol!==1)bad('Обновите подключение Desk.')
        chat.checkedTurn=Date.now()
        if(current&&current===chat.turnId&&info.finished===current&&!info.active&&!chat.pending.size){
          chat.turnId=null
          chat.answer=null
          chat.owned=false
          chat.signature=null
          chat.lastRead=0
          chat.activity=''
          chat.signal()
        }else if(info.active&&!chat.turnId)chat.begin(info.active)
      }
      const checkPage=verifyTurn&&Date.now()-(chat.pageRead||0)>=60000
      await chat.refresh(!p.rev,hard||!!checkPage)
      if(host.spec.durable&&chat.subscribed!==host.bridge.generation){
        const generation=host.bridge.generation
        const r=await host.bridge.call('handoff/attach',{threadId:chat.id})
        if(generation!==host.bridge.generation||r?.protocol!==1)bad('Обновите подключение Desk.')
        chat.subscribed=generation
        chat.checkedTurn=Date.now()
        if(r.active)chat.begin(r.active)
      }
      return chat.wait(p.rev,signal,p.compact===true)
    }
    if(p.action==='older'){
      const chat=await host.chat(p.threadId)
      if(!p.cursor)bad('Нет более ранних сообщений.')
      const {messages,older}=await chat.page(trim(p.cursor,4096))
      return {messages,older}
    }
    if(p.action==='queueItems')return {items:await (await host.chat(p.threadId)).queueItems()}
    if(!['send','queue','cancelQueued','steer','interrupt','reply','create'].includes(p.action))bad('Неизвестная операция.')
    if(!/^[a-f0-9-]{36}$/i.test(p.nonce))bad('Не указан номер операции.')
    const previous=this.requests.get(p.nonce)
    if(previous){
      if(previous.host!==p.host||previous.id!==p.threadId||previous.action!==p.action)bad('Эта операция уже использована.')
      return previous.task
    }
    const task=this.write(host,p)
    this.requests.set(p.nonce,{host:p.host,id:p.threadId,action:p.action,task,time:Date.now()})
    return task
  }
  async write(host,p){
    if(p.action==='create')return host.create(p)
    const chat=host.chats.get(p.threadId)
    if(!chat||!host.bridge.connected)bad('Сначала откройте нужный чат и проверьте соединение.')
    if(p.action==='reply')return chat.reply(p)
    if(p.action==='cancelQueued')return chat.cancelQueued(p.jobId)
    if(p.action==='interrupt'){
      if(!chat.owned||!chat.turnId||chat.turnId!==p.expectedTurnId)bad('Ответ уже завершён или изменился.')
      await host.bridge.call('turn/interrupt',{threadId:chat.id,turnId:chat.turnId})
      return {stopping:true}
    }
    return chat.input(p)
  }
  sweep(){
    for(const [key,r] of this.requests)if(Date.now()-r.time>3600000)this.requests.delete(key)
    for(const h of this.hosts.values()){
      for(const [id,t] of h.chats){
        if(t.voice||t.sending||t.turnId||t.queued||t.pending.size||Date.now()-t.touched<600000)continue
        if(t.owned||t.subscribed!=null)t.release().catch(()=>{})
        else h.chats.delete(id)
      }
      // A server left on for future phone visits should not keep empty
      // desktop proxies open on every computer. A later watch reconnects.
      const b=h.bridge
      if(h.spec.durable&&!h.chats.size&&b.connected&&!b.pending?.size&&Date.now()-h.touched>=600000){
        b.disconnect()
        b.retryAt=0
      }
    }
  }
}
module.exports={Desk,Host,Chat,userInput}
