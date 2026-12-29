'use strict'
const fs=require('node:fs')
const path=require('node:path')
const http=require('node:http')
const {randomBytes}=require('node:crypto')
const {Desk}=require('./desk')
const {devices}=require('./connections')
const storage=path.join(process.env.LOCALAPPDATA||require('node:os').homedir(),'HandoffDesk')
const port=18775
const origin='http://127.0.0.1:'+port
const random=()=>randomBytes(32).toString('hex')
const files=new Map([['/','index.html'],['/style.css','style.css'],['/layout.js','layout.js'],['/ui.js','ui.js'],['/icon.svg','icon.svg']])
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'}
function serverFor(desk,dir=storage,mobile=null){
  const sessions=new Set()
  const bindings=new Map()
  const instance=random()
  fs.mkdirSync(dir,{recursive:true})
  const timer=setInterval(()=>{
    desk.sweep()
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
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    const denied=()=>send(403,{error:'Доступ закрыт. Запустите Handoff Desk с рабочего стола.'})
    const site=mobile?.origin||'http://127.0.0.1:'+server.address()?.port
    if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!==new URL(site).host)return denied()
    const from=req.headers['x-forwarded-for']?.split(',').at(-1)?.trim()
    const peer=JSON.stringify([from,req.headers['tailscale-user-login']])
    if(mobile&&(!mobile.enabled||!req.headers['tailscale-user-login']||!require('node:net').isIP(from||'')||
      req.headers['x-forwarded-proto']!=='https'))return denied()
    if(req.method==='GET'){
      if(req.url==='/ping')return send(200,{instance})
      const name=files.get(req.url)
      if(!name)return send(404,{error:'Нет такой страницы.'})
      try{
        const data=fs.readFileSync(path.join(__dirname,'public',name))
        res.writeHead(200,{'Content-Type':types[path.extname(name)]+'; charset=utf-8'})
        return res.end(data)
      }catch{return send(500,{error:'Файл приложения недоступен.'})}
    }
    if(req.method!=='POST'||req.url!=='/api'||req.headers.origin!==site||
       req.headers['content-type']!=='application/json'||req.headers['x-handoff-desk']!=='1')return denied()
    const abort=new AbortController()
    res.on('close',()=>abort.abort())
    let p
    try{
      const data=[]
      let size=0
      for await(const chunk of req){
        size+=chunk.length
        if(size>150000)return send(413,{error:'Слишком большой запрос.'})
        data.push(chunk)
      }
      p=JSON.parse(Buffer.concat(data).toString())
      if(!p||Array.isArray(p)||typeof p!=='object')return denied()
    }catch{return send(400,{error:'Некорректный запрос.'})}
    if(p.action==='unlock'){
      if(typeof p.grant!=='string'||!/^[a-f0-9]{64}$/.test(p.grant))return denied()
      if(mobile){
        if(!mobile.claim(p.grant))return denied()
        sessions.clear();bindings.clear()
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
      if(mobile)bindings.set(session,peer)
      if(sessions.size>32)sessions.delete(sessions.values().next().value)
      return send(200,{session})
    }
    const token=req.headers['x-desk-session']
    if(!sessions.has(token)||mobile&&bindings.get(token)!==peer)return denied()
    if(mobile){
      if(p.action==='close')return denied()
      if(p.action==='logout'){
        sessions.delete(token);bindings.delete(token);mobile.stopScreen()
        return send(200,{closed:true})
      }
    }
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
    try{
      let result
      if(mobile&&p.action==='screen')result=await mobile.screen(p)
      else if(mobile&&p.action==='desktops')result=mobile.desktops()
      else result=await desk.perform(p,abort.signal)
      if(mobile&&(!mobile.enabled||!sessions.has(token)))return denied()
      send(200,mobile&&p.action==='bootstrap'?{...result,mobile:true}:result)
    }
    catch(err){send(409,{error:err.code&&typeof err.code==='string'?'Проверьте соединение и настройку Handoff.':String(err.message).slice(0,320)})}
  })
  server.on('close',()=>clearInterval(timer))
  server.instance=instance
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
