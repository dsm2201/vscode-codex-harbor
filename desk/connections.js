'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createInterface, stringify } = require('../lib/rpcLines')
const { EventEmitter } = require('node:events')
const { createHash } = require('node:crypto')
const { localProcess, remoteProcess, desktopError } = require('../lib/transport')
const { load, peer } = require('../lib/model')
const home = os.homedir()

// Reuse only the Handoff connections the wizard has actually applied. Never
// accept a host, executable, SSH argument, environment or working dir over HTTP.
function devices(storageRoot,durable=false,windowEnv) {
  const store = path.join(process.env.APPDATA || home, 'Code/User/globalStorage')
  const root = storageRoot || path.join(store, 'dsm2201.codex-handoff')
  const env = load(path.join(root, 'environment.json'), {})
  const switcher = path.join(store,'tahaluh.tahaluh-codex-account-switcher')
  const file = load(path.join(root, 'rollback.json'), null)?.file
  let config = { mode: env.self?.mode === 'switcher' ? 'switcher' : 'direct', remotes: [] }
  let dir
  if (file) {
    dir = path.dirname(path.resolve(file))
    if (path.dirname(dir).toLowerCase() !== path.join(root,'versions').toLowerCase() ||
      path.basename(file).toLowerCase() !== 'codexhandoff.exe') throw Error('Проверьте запускатель Handoff.')
    config = load(path.join(dir, 'config.json'), config)
  }
  const profile=windowEnv&&config.mode==='switcher'
    ?()=>typeof windowEnv==='function'?windowEnv(switcher):require('../lib/deskProfile').readWindowProfile(switcher,windowEnv):undefined
  function local(persistent=durable) {
    if(windowEnv && config.mode==='switcher'){
      const {unavailable}=require('../lib/deskProfile')
      const target=profile()
      if(!target)throw Error(unavailable)
      return persistent?require('../lib/transport').localDeskProcess(config,target.home)
        :localProcess(config,['app-server'],{probe:true,probeHome:target.home})
    }
    // The standalone server has no VS Code host and keeps its own selection.
    // Use the local selection, never the incoming SSH pin. Probe mode launches
    // Codex directly and does not replace the switcher's current IDE runtime.
    if (config.mode === 'switcher') {
      const account = load(path.join(switcher,'selection.json'), {})?.accountId
      const enabled = (load(path.join(switcher,'accounts.json'), {})?.accounts || []).filter(p=>p.enabled && p.id && p.codexHome)
      const selected = account ? enabled.find(p=>p.id === account) : enabled[0]
      if (!selected || !fs.existsSync(selected.codexHome)) throw Error('Выберите профиль Codex на этом ПК.')
      if(durable)return require('../lib/transport').localDeskProcess(config,selected.codexHome)
      return localProcess(config, ['app-server'], {probe:true,probeHome:selected.codexHome})
    }
    if(persistent)return require('../lib/transport').localDeskProcess(config)
    return localProcess(config, ['app-server'])
  }
  const specs = [{ id:'local', local:true, storage:q=>require('../lib/storage').execute(q), durable, name:env.self?.name || os.hostname(), start:()=>local(),
    profile, startList:windowEnv?()=>local(false):undefined,
    watch:()=>require('../lib/sessionWatch').localWatch() }]
  for (const raw of config.remotes || []) {
    const p = peer(raw)
    if (!p.enabled) continue
    const id = createHash('sha256').update(JSON.stringify([p.host,p.port,p.machine,p.user,p.serverKey])).digest('hex').slice(0,20)
    if (specs.some(x=>x.id === id)) continue
    let capable=!p.serverKey
    specs.push({ id, name:p.name, local:false, storage:q=>require('../lib/storage').execute(q,p,dir), durable:durable&&capable, screen:capable?()=>remoteProcess(p,dir,'screen'):undefined, start:()=>{
      const proc=remoteProcess(p,dir,durable?'desk':'')
      if(!capable){
        let tail=''
        const check=b=>{
          tail=(tail+b.toString()).slice(-1024)
          if(tail.includes('HANDOFF_SESSION_CAPABLE=1')){
            capable=true
            proc.stderr.off('data',check)
          }
        }
        proc.stderr.on('data',check)
      }
      return proc
    },watch:()=>capable?require('../lib/sessionWatch').remoteWatch(p,dir):null })
  }
  return specs
}

function rpcError(err) {
  const text = String(err?.message || '')
  const issue = require('../lib/diagnose').reason(text)
  let message = 'Codex отклонил запрос. Проверьте проект и подключение.'
  let login = false
  const unsupported = err?.code === -32601 || /unknown (method|variant)|method not found|unsupported method|unrecognized method|обновите Harbor/i.test(text)
  if (unsupported) message = 'Фоновый процесс не поддерживает действие. Проверьте версии Harbor и Codex на обоих ПК.'
  else if (/locked|another (client|process|app)|already (open|in use)|writer|busy|ownership|in another/i.test(text)) {
    message = 'Codex пока занят. Проверьте текущий ответ и очередь. Окно можно оставить открытым.'
  } else if (/rate.?limit|quota|usage limit|429/i.test(text)) message = 'Достигнут лимит профиля Codex.'
  else if (!/timeout|timed out|connection reset|network|publickey|ssh\b|forbidden|pagination|cursor|page token|\b(403|50[0234])\b/i.test(text) &&
      (['login','revoked','expired'].includes(issue) || err?.code===401 || /\blogin required\b/i.test(text))) {
    login=true
    message='Нужен вход в Codex на этом компьютере.'
  }
  else if (/provider.*mismatch|model provider/i.test(text)) message = 'Для продолжения нужен исходный провайдер модели.'
  else if (/not found|no rollout|does not exist/i.test(text)) message = 'Чат или проект недоступен. Обновите список.'
  else if (/active turn|turn.*mismatch|steer|expected.*turn/i.test(text)) message = 'Текущий ответ уже изменился. Проверьте последние сообщения.'
  else if (/experimental/i.test(text)) message = 'Эта версия Codex не поддерживает действие.'
  const e = new Error(message)
  e.code = err?.code
  if(unsupported)e.unsupported=true
  if(login)e.loginRequired=true
  return e
}

class Bridge extends EventEmitter {
  constructor(spec) {
    super()
    this.spec = spec
    this.seq = 0
    this.pending = new Map()
    this.connected = false
    this.failure = ''
    this.retryAt = 0
    this.generation = 0
  }
  async open(force = false) {
    if (this.suspended) throw Error('Запустите Harbor на компьютерах.')
    if (this.ready) return this.ready
    if (!force && Date.now() < this.retryAt) throw Error(this.failure)
    let proc
    try {proc = this.spec.start()} catch(err) {
      this.failure = err.message
      this.retryAt = Date.now()+10000
      throw err
    }
    this.child = proc
    this.generation++
    let diagnosis = 'Соединение прервано. Проверьте питание, Tailscale и Handoff.'
    const dead = ()=>this.disconnect(proc,desktopError(proc.desktopIssue)||diagnosis)
    proc.once('error', dead)
    proc.once('exit', dead)
    proc.once('close', dead)
    proc.stdin.on('error', dead)
    proc.stdout.on('error', dead)
    proc.stderr.on('error', dead)
    proc.stderr.on('data', chunk=>{
      const details=chunk.toString()
      if (desktopError(details)) diagnosis=desktopError(details)
      if (/HANDOFF_PIN|HANDOFF_SWITCHER/i.test(details)) diagnosis='Профиль входящих SSH недоступен.'
      if (/host key verification|REMOTE HOST IDENTIFICATION/i.test(details)) diagnosis='Проверьте ключ компьютера в Handoff.'
      if (/permission denied/i.test(details)) diagnosis='Нет доступа по SSH. Проверьте настройки Handoff.'
      if (/HANDOFF_MACHINE|HANDOFF_USER/i.test(details)) diagnosis='Компьютер или пользователь не совпадает с настройкой Handoff.'
    })
    createInterface({input:proc.stdout,crlfDelay:Infinity}).on('error',dead).on('line',line=>{
      if (this.child !== proc) return
      let m
      try {m = JSON.parse(line)} catch {return}
      if (m.method) {
        this.emit('message',m)
        return
      }
      const task = this.pending.get(m.id)
      if (!task) return
      clearTimeout(task.timer)
      this.pending.delete(m.id)
      if (m.error) task.reject(rpcError(m.error))
      else task.resolve(m.result)
    })
    this.ready = this.call('initialize',{clientInfo:{name:'handoff_desk',title:'Codex Harbor',version:'0.1.0'},
      capabilities:{experimentalApi:true}},this.spec.durable?32000:22000).then(()=>{
      if (this.child!==proc) throw Error('Подключение сменилось.')
      this.write({method:'initialized'})
      this.connected=true
      this.failure=''
      this.emit('ready')
    }).catch(err=>{this.disconnect(proc,err.message);throw err})
    return this.ready
  }
  write(msg) {
    if (!this.child?.stdin.writable) throw Error('Нет соединения с Codex.')
    this.child.stdin.write(stringify(msg)+'\n')
  }
  call(method,params,timeout=30000) {
    const id=++this.seq
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        this.pending.delete(id)
        reject(Error('Нет подтверждения от Codex. Проверьте чат перед повторной отправкой.'))
      },timeout)
      this.pending.set(id,{resolve,reject,timer})
      try {this.write({id,method,params})}
      catch(e){clearTimeout(timer);this.pending.delete(id);reject(e)}
    })
  }
  disconnect(proc=this.child,reason='Соединение закрыто.') {
    if(!proc || proc!==this.child)return
    this.child = this.ready = null
    this.connected = false
    this.failure = reason
    this.retryAt = Date.now()+10000
    for(const task of this.pending.values()) {
      clearTimeout(task.timer)
      task.reject(Error(reason+' Перед повтором проверьте историю.'))
    }
    this.pending.clear()
    proc.stdin.end()
    // A native child of the CLI may still hold a duplicate Windows pipe
    // after the app-server has exited. No response is valid past disconnect.
    proc.stdout.destroy()
    proc.stderr.destroy()
    setTimeout(()=>{if(proc.exitCode===null)proc.kill()},1800).unref()
    this.emit('disconnect')
  }
}

module.exports={ devices, Bridge, rpcError }
