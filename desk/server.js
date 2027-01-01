'use strict'
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const {randomBytes}=require('node:crypto')
const {Desk}=require('./desk')
const {devices}=require('./connections')
const {credential,cookie}=require('../lib/mobileTrust')
const storage=path.join(process.env.LOCALAPPDATA||require('node:os').homedir(),'HandoffDesk')
const port=18775
const origin='http://127.0.0.1:'+port
const random=()=>randomBytes(32).toString('hex')
const files=new Map([['/','index.html'],['/style.css','style.css'],['/layout.js','layout.js'],['/ui.js','ui.js'],['/icon.svg','icon.svg']])
for(const name of ['shortcuts.js','office.js','officeTalk.js','money.js','orbit.js','knowledge.js','dialogue.js','office.css'])files.set('/'+name,name)
for(const name of ['mobile.js','speech.js','callStage.js','call.js','call.css','manifest.webmanifest','sw.js','harbor-192.png','harbor-512.png'])files.set('/'+name,name)
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'}
function serverFor(desk,dir=storage,mobile=null){
  const sessions=new Set()
  const bindings=new Map()
  let office
  const voice=mobile&&new (require('./voice').Voice)(desk,()=>{
    if(mobile.mode==='trusted'&&mobile.root&&workers&&!workers.paused&&!workers.changing)return getOffice()
  })
  const workers=mobile?.bound&&new (require('../lib/mobileWorkers').MobileWorkers)(mobile,dir,desk,voice)
  function getOffice(){
    const {Office}=require('../lib/office')
    if(office)try{office.guard(()=>true)}catch{office.dispose();office=null}
    return office??=new Office(mobile.root,desk,j=>mobile.push?.delegated(j.client,j.host,j.threadId,j.state))
  }
  if(workers)mobile.workers=workers
  let updates
  function revoke(id){
    if(id&&voice?.current?.device===id)voice.end()
    for(const [key,b] of bindings)if(b.id===id){sessions.delete(key);bindings.delete(key)}
  }
  const instance=random()
  fs.mkdirSync(dir,{recursive:true})
  const timer=setInterval(()=>{
    desk.sweep()
    if(mobile?.mode==='trusted'&&mobile.enabled&&mobile.root&&workers&&!workers.paused&&!workers.changing){
      try{
        const o=getOffice()
        void o.catalog.refresh(()=>office===o&&!workers.paused&&!workers.changing,false,true)
        void o.vault.maintain()
      }catch{/* Independent of the live chat transport. */}
    }
    if(mobile)return
    let names
    try{names=fs.readdirSync(dir)}catch{return}
    for(const f of names){
      if(!/^grant-[a-f0-9]{64}$/.test(f))continue
      const file=path.join(dir,f)
      try{if(Date.now()-fs.statSync(file).mtimeMs>65000)fs.unlinkSync(file)}catch{}
    }
  },60000)
  timer.unref()
  const server=http.createServer(async(req,res)=>{
    const send=(code,v)=>{
      if(res.destroyed||res.writableEnded)return
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(v))
    }
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; worker-src 'self'; manifest-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    const denied=()=>send(403,{error:'Доступ закрыт. Откройте Codex Harbor в VS Code.'})
    const site=mobile?.origin||'http://127.0.0.1:'+server.address()?.port
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(site).host)return denied()
    const from=req.headers['x-forwarded-for']?.split(',').at(-1)?.trim()
    const peer=JSON.stringify([from,req.headers['tailscale-user-login']])
    const identity={ip:from,login:req.headers['tailscale-user-login']}
    if(mobile&&(!mobile.enabled||!req.headers['tailscale-user-login']||!require('node:net').isIP(from||'')||
      req.headers['x-forwarded-proto']!=='https'))return denied()
    if(req.method==='GET'){
      if(req.url==='/ping')return send(200,{instance})
      const name=files.get(req.url)
      if(!name)return send(404,{error:'Нет такой страницы.'})
      try{
        const data=fs.readFileSync(path.join(__dirname,'public',name))
        res.writeHead(200,{'Content-Type':types[path.extname(name)]+(name.endsWith('.png')?'':'; charset=utf-8')})
        return res.end(data)
      }catch{return send(500,{error:'Файл приложения недоступен.'})}
    }
    if(req.method!=='POST'||req.url!=='/api'||req.headers.origin!==site||
       req.headers['content-type']!=='application/json'||req.headers['x-handoff-desk']!=='1')return denied()
    const abort=new AbortController()
    res.on('close',()=>abort.abort())
    const token=req.headers['x-desk-session']
    const binding=bindings.get(token)
    const device=binding?.id
    const proof=mobile&&credential(req.headers.cookie)
    const valid=()=>sessions.has(token)&&(!mobile||mobile.enabled&&binding?.peer===peer&&
      (!device||proof===binding.proof)&&mobile.current(device))
    const maxSize=mobile&&valid()?4200000:150000
    let p
    try{
      const data=[]
      let size=0
      for await(const chunk of req){
        size+=chunk.length
        if(size>maxSize)return send(413,{error:'Слишком большой запрос.'})
        data.push(chunk)
      }
      p=JSON.parse(Buffer.concat(data).toString())
      if(!p||Array.isArray(p)||typeof p!=='object')return denied()
    }catch{return send(400,{error:'Некорректный запрос.'})}
    if(p.action==='unlock'||mobile&&p.action==='resume'){
      const unlock=p.action==='unlock'
      if(unlock&&(typeof p.grant!=='string'||!/^[a-f0-9]{64}$/.test(p.grant)))return denied()
      let access
      if(mobile){
        try{
          access=unlock?await mobile.claim(p.grant,identity,abort.signal):await mobile.resume(identity,proof)
          if(!access||!mobile.enabled||!mobile.current(access.id))return denied()
          if(access.secret)res.setHeader('Set-Cookie',cookie(access.secret))
          if(!access.id)mobile.guestSession()
        }catch{return send(503,{error:'Проверь Tailscale и подтверждение устройства в Harbor.'})}
      }else{
        const key=path.join(dir,'grant-'+p.grant)
        try{
          const birth=fs.statSync(key).mtimeMs
          const target=fs.readFileSync(key,'utf8')
          fs.unlinkSync(key)
          if(target!==instance||Date.now()-birth>60000)return denied()
        }catch{return denied()}
      }
      const session=random()
      sessions.add(session)
      if(mobile)bindings.set(session,{peer,id:access.id,proof:access.secret})
      if(sessions.size>32){
        const oldest=sessions.values().next().value
        if(voice?.current?.token===oldest)voice.end()
        sessions.delete(oldest);bindings.delete(oldest)
      }
      return send(200,{session,device:access?.id,selected:access?.selected})
    }
    if(!valid())return denied()
    if(p.action==='updates'){
      if(!workers?.file||!device||!proof||mobile?.mode!=='trusted'||!mobile.root||!['status','start'].includes(p.op))return denied()
      try{
        updates??=new (require('../lib/mobileUpdates').MobileUpdates)(workers,dir)
        const state=p.op==='status'?await updates.read():updates.start(()=>mobile.enabled&&mobile.current(device)&&mobile.workers===workers)
        return valid()?send(200,state):denied()
      }catch{return send(409,{error:'Сначала завершите задачи и звонки и проверьте, что Harbor запущен.'})}
    }
    if(p.action==='workers'){
      if(!workers?.file||!device||!proof||mobile.mode!=='trusted')return denied()
      try{
        const reply=await workers.change(p.op,valid)
        return valid()?send(200,reply):denied()
      }catch(e){return send(409,{error:e.code?'Не удалось сохранить режим Harbor.':e.message})}
    }
    if(workers?.paused&&!['bootstrap','logout','pushOff','pushStatus','resolveEvent'].includes(p.action))
      return send(409,{paused:true,error:'Подключения Harbor остановлены.'})
    if(p.action==='office'){
      if(!device||!proof||mobile?.mode!=='trusted'||!mobile.root||!workers||workers.changing)return denied()
      const {OfficeError}=require('../lib/office')
      // The short ask acknowledgement ends the request. Continue only while
      // the authenticated session AND the original account remain valid.
      const allowed=()=>valid()&&!workers.paused&&!workers.changing&&(['state','ask'].includes(p.op)||!abort.signal.aborted)
      workers.active++
      try{
        const current=voice?.current
        const data=await getOffice().handle(p,device,allowed)
        if(p.op==='submit'&&current?.office&&current.live&&current===voice.current&&
           current.token===token&&current.device===device&&allowed()){
          // A display or speech error cannot invalidate an acknowledged send.
          try{current.session.submitted(data.id)}catch{}
        }
        return allowed()?send(200,data):denied()
      }catch(e){
        return send(409,{error:e instanceof OfficeError?e.message:'Проверьте связь с выбранным ПК, его профиль и версию Harbor.'})
      }finally{workers.active--}
    }
    if(p.action==='voice'){
      if(workers?.updating&&p.op==='start')return send(409,{error:'Дождитесь обновления компьютеров.'})
      if(!mobile||!device||!proof||mobile.mode!=='trusted'||workers?.changing)return denied()
      if(workers)workers.active++
      try{
        const reply=await voice.request(p,token,device,()=>valid()&&!workers?.paused&&!workers?.changing,abort.signal)
        if(!valid())return denied()
        return send(200,reply)
      }catch(e){
        if(!valid())return denied()
        return send(409,{error:voice.message(e)})
      }finally{if(workers)workers.active--}
    }
    if(mobile){
      if(p.action==='close')return denied()
      if(p.action==='logout'){
        if(device){
          try{mobile.forget(device,res)}catch{return send(409,{error:'Не удалось отозвать доверие. Проверь доступ в Harbor.'})}
          res.setHeader('Set-Cookie',cookie(''))
        }else mobile.stopGuest()
        return send(200,{closed:true})
      }
      if(['pushKey','pushSave','pushOff','pushTest'].includes(p.action)){
        if(!device||!mobile.push)return denied()
        try{
          const result=await mobile.push.configure(device,p)
          return valid()?send(200,result):denied()
        }catch{return send(409,{error:'Web Push недоступен. Проверь разрешения, подключение и подписку.'})}
      }
      if(p.action==='resolveEvent'){
        if(!device||!mobile.push)return denied()
        const row=await mobile.push.resolve(device,p.ref).catch(()=>null)
        if(!valid())return denied()
        return row&&desk.hosts.has(row.host)?send(200,row):send(404,{error:'Событие недоступно. Открой журнал на этом устройстве.'})
      }
    }
    if(p.action==='exchange'&&(!mobile||!device))return denied()
    if(p.action==='close'){
      for(const h of desk.hosts.values())for(const c of h.chats.values()){
        if(c.turnId||c.sending||c.pending.size)return send(409,{error:'Есть незавершённые задачи. Дождитесь ответа или остановите их в карточках.'})
      }
      sessions.clear()
      send(200,{closed:true})
      server.close()
      for(const h of desk.hosts.values())h.bridge.disconnect()
      return
    }
    const track=workers&&!['watch','bootstrap','activity','desktops','column','list','overview','older'].includes(p.action)
    if(track)workers.active++
    try{
      let result
      if(mobile&&p.action==='screen')result=await mobile.screen(p,device)
      else if(mobile&&p.action==='desktops')result=mobile.desktops()
      else result=await desk.perform(p,abort.signal)
      if(mobile&&!valid())return denied()
      if(p.action==='watch'&&!abort.signal.aborted&&device&&desk.hosts.has(p.host)&&typeof p.threadId==='string'&&p.threadId.length<=128)
        mobile.push?.watch(device,p.slot,p.host,p.threadId)
      send(200,mobile&&p.action==='bootstrap'?{...result,mobile:true,device,
        workers:!!(device&&workers?.file&&mobile.mode==='trusted'),paused:!!workers?.paused,
        slots:device?mobile.push?.watches.get(device)?.map(s=>s&&({host:s.host,id:s.threadId})):undefined}:result)
    }
    catch(err){
      if(mobile&&!valid())return denied()
      send(409,{error:err.code&&typeof err.code==='string'?'Проверьте соединение и настройку Handoff.':String(err.message).slice(0,320)})
    }finally{if(track)workers.active--}
  })
  server.on('close',()=>{clearInterval(timer);voice?.end();office?.dispose()})
  server.instance=instance
  server.revoke=revoke
  return server
}
if(require.main===module){
  // Do not run independent Codex sessions as descendants of the editing thread.
  for(const name of Object.keys(process.env)){
    if(/^CODEX_(THREAD_ID|TURN_ID|HOME|ACCOUNT_PROFILES_.*|SQLITE_HOME|SHELL.*|INTERNAL.*)$/.test(name))delete process.env[name]
  }
  process.chdir(require('node:os').homedir())
  const server=serverFor(new Desk(devices()))
  server.listen(port,'127.0.0.1',()=>fs.writeFileSync(path.join(storage,'instance'),server.instance))
}
module.exports={serverFor,storage,origin,random,port}
