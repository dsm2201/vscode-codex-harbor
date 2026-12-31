'use strict'
// Local HTTPS reverse proxy and temporary Tailscale identity. No real peer,
// microphone, hosted chat, certificate store or notification service is used.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const {X509Certificate,createHash}=require('node:crypto')
const {create}=require('./fixture')
const {serverFor}=require('../server')
const {Mobile}=require('../../lib/mobile')
const {MobilePush,keys}=require('../../lib/mobilePush')

function certificate(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'harbor-https-test-'))
  const key=path.join(dir,'fixture.key'),cert=path.join(dir,'fixture.crt')
  const exe=path.join(process.env.ProgramFiles||'','Git','usr','bin','openssl.exe')
  try{
    const config=path.join(dir,'fixture.cnf')
    fs.writeFileSync(config,'[req]\ndistinguished_name=dn\n[dn]\n')
    execFileSync(fs.existsSync(exe)?exe:'openssl',['req','-config',config,'-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1',
      '-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],
      {windowsHide:true,stdio:['ignore','ignore','pipe']})
    const tls={key:fs.readFileSync(key),cert:fs.readFileSync(cert)}
    const spki=new X509Certificate(tls.cert).publicKey.export({format:'der',type:'spki'})
    return {tls,pin:createHash('sha256').update(spki).digest('base64')}
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
async function check({tls,send,run,click,resize,ready,until,shot,output,storage,pause}){
  const m=new Mobile(storage,()=>{},async()=>true)
  m.mode='pair';m.enabled=true;m.scope=()=>m.bound;m.bound='a'.repeat(64);m.desk=create()
  const vault=new Map(),deliveries=[]
  m.push=new MobilePush({get:key=>vault.get(key),store:(key,value)=>vault.set(key,value),delete:key=>vault.delete(key)},
    id=>m.current(id),async(endpoint,p)=>{deliveries.push(p);return {ok:true,status:201}})
  for(const h of m.desk.hosts.values())h.notify=(id,event)=>m.push.notify(h.spec.id,id,event)
  m.trust.whois=async ip=>({Node:{StableID:'phone',User:5,Addresses:[ip+'/32']},UserProfile:{ID:5,LoginName:'test'}})
  m.server=serverFor(m.desk,storage,m)
  await new Promise(resolve=>m.server.listen(0,'127.0.0.1',resolve))
  const proxy=require('node:https').createServer(tls,(req,res)=>{
    const upstream=require('node:http').request({hostname:'127.0.0.1',port:m.server.address().port,path:req.url,method:req.method,
      headers:{...req.headers,'tailscale-user-login':'test','x-forwarded-for':'100.64.1.1','x-forwarded-proto':'https'}},r=>{
        res.writeHead(r.statusCode,r.headers);r.pipe(res)
      })
    upstream.on('error',()=>res.destroy())
    res.on('close',()=>upstream.destroy())
    req.pipe(upstream)
  })
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve))
  m.origin='https://127.0.0.1:'+proxy.address().port
  const bridge=m.desk.hosts.get('m0').bridge
  try{
    await resize(390,true,844)
    await send('Page.navigate',{url:m.link({host:'m0',id:'a'})})
    await pause(500)
    assert.ok(await ready(),await run('document.querySelector("#gate").textContent'))
    assert.equal(await run('location.hash'),"")
    assert.ok(await until('navigator.serviceWorker.controller!==null'))
    assert.ok(await run('!document.cookie.includes("HarborPhone")'))
    assert.equal(await run('document.querySelectorAll("input[type=file]").length'),3)
    await run('window.confirm=()=>true;window.SpeechRecognition=class{start(){this.onresult({resultIndex:0,results:[{isFinal:true,0:{transcript:"Проверка звука"}}]});this.onend()}}')
    await click('.hd-card [aria-label="Диктовать сообщение"]')
    assert.equal(await run('handoff.cards[0].field.value'),'Проверка звука')
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,0)
    await run('(async()=>{const f=document.querySelector("input[type=file]"),d=new DataTransfer();d.items.add(new File([await (await fetch("/harbor-192.png")).blob()],"image.png",{type:"image/png"}));f.files=d.files;f.dispatchEvent(new Event("change"))})()')
    assert.ok(await until('!!document.querySelector(".phone-tray img")'))
    const local=m.desk.hosts.get('m0')
    local.spec.durable=true
    const original=bridge.call.bind(bridge)
    const inbox=new (require('../../lib/exchange').Exchange)(storage)
    bridge.call=(method,args)=>method==='handoff/exchange'?Promise.resolve(inbox.handle(bridge,
      {...args,threadId:'00000000-0000-0000-0000-000000000001'})):method==='handoff/overview'?Promise.resolve({
      tabs:[{id:'b',status:'working'},{id:'a',status:'idle'}],
      events:[{id:'a',at:Date.now(),kind:'question'}]
    }):method==='handoff/attach'?Promise.resolve({protocol:1}):original(method,args)
    await click('.hd-card .ide-tabs')
    await click('dialog .places')
    await run('document.querySelector("dialog input").value="Разработка"')
    await click('.place-save')
    assert.ok(await until('!!document.querySelector(".place-open")'))
    await click('#dismiss')
    await click('.hd-card .ide-tabs')
    assert.ok(await until('!!document.querySelector(".live-feed [data-event=working]")'))
    await click('.live-feed [data-event=working]')
    assert.ok(await until('!handoff.cards[0].field.disabled&&!handoff.cards[0].field.value'))
    await click('.hd-card .ide-tabs')
    await click('dialog .places')
    await click('dialog .place-open')
    assert.ok(await until('!handoff.cards[0].field.disabled&&handoff.cards[0].field.value==="Проверка звука"&&!!document.querySelector(".phone-tray img")'))
    await click('.hd-card .ide-tabs')
    await click('dialog .exchange')
    assert.ok(await until('!!document.querySelector("dialog input[type=file]")'))
    await run('(()=>{const f=document.querySelector("dialog input[type=file]"),d=new DataTransfer();d.items.add(new File(["text"],"check.txt"));f.files=d.files;f.dispatchEvent(new Event("change"))})()')
    assert.ok(await until('document.querySelector("dialog").textContent.includes("сохранён и проверен")'))
    await run('[...document.querySelectorAll("dialog button")].find(b=>b.textContent==="Обновить").click()')
    assert.ok(await until('document.querySelector("dialog").textContent.includes("check.txt ·")'))
    await run('[...document.querySelectorAll("dialog button")].find(b=>b.textContent.startsWith("check.txt")).click()')
    assert.ok(await until('!!document.querySelector("dialog a[download]")'))
    await click('#dismiss')
    await click('.hd-card .ide-tabs')
    await run('[...document.querySelectorAll("dialog button")].find(b=>b.textContent==="Журнал событий").click()')
    assert.ok(await until('!!document.querySelector(".live-feed [data-event=question]")'))
    await click('.live-feed [data-event=question]')
    assert.ok(await until('!handoff.cards[0].field.disabled&&handoff.cards[0].field.value==="Проверка звука"&&!!document.querySelector(".phone-tray img")'))
    local.spec.durable=false
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,0)
    await shot(output+'-phone',390,844)
    await click('.hd-card .hd-send')
    await pause(300)
    const turns=bridge.calls.filter(c=>c.method==='turn/start')
    assert.equal(turns.length,1)
    assert.equal(turns[0].p.input[0].text,'Проверка звука')
    assert.match(turns[0].p.input[1].url,/^data:image\/jpeg;base64,/)
    await click('.hd-card[data-id="0"] .hd-zoom')
    assert.equal(await run('document.querySelector("[data-mode=focus]").getAttribute("aria-pressed")'),'true')
    await run('sessionStorage.clear()')
    await send('Page.reload',{ignoreCache:true});await pause(600)
    assert.ok(await ready())
    assert.equal(await run('document.querySelector("[data-mode=focus]").getAttribute("aria-pressed")'),'true')
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,1)
    await click('[data-mode=columns]')
    for(const width of [360,390,430]){
      await resize(width,false,800)
      assert.equal(await run('document.body.scrollWidth<=innerWidth && handoff.cards.every(c=>!c.node.hidden&&c.field.clientWidth>55)'),true)
    }
    await click('#settings')
    assert.ok(await run('document.querySelector("dialog").textContent.includes("Доверенное устройство")'))
    const toggle='[...document.querySelectorAll("dialog button")].find(b=>b.textContent.includes(" уведомления"))'
    assert.ok(await until(toggle+'?.disabled===false',3500),await run('document.querySelector("dialog").textContent'))
    await shot(output+'-phone-settings',430,800)
    const fake={endpoint:'https://web.push.apple.com/test',keys:{auth:Buffer.alloc(16,1).toString('base64url'),p256dh:keys().publicKey}}
    await run('Notification.requestPermission=async()=>"granted";PushManager.prototype.subscribe=async options=>{if(options.applicationServerKey.byteLength!==65)throw Error();return {toJSON:()=>('+JSON.stringify(fake)+')}}')
    await run(toggle+'.click()')
    assert.ok(await until(toggle+'?.textContent==="Выключить уведомления"',3000))
    bridge.notify('turn/completed',{turn:{id:'newturn',status:'completed',items:[]}})
    await m.push.serial(m.trust.list()[0].id,()=>{})
    assert.equal(deliveries.length,1)
    assert.equal(deliveries[0].body.byteLength,4096)
    await run(toggle+'.click()')
    assert.ok(await until(toggle+'?.textContent==="Включить уведомления"',3000))
    await click('#dismiss')
    await run('window.speechSynthesis.getVoices=()=>[{lang:"ru",localService:true}];window.SpeechSynthesisUtterance=class{constructor(t){this.text=t}};window.speechSynthesis.speak=u=>{window.spoken=u.text;u.onend()}')
    await click('.hd-card [aria-label="Прослушать ответ"]')
    assert.equal(await run('window.spoken'),'world')
    const app=m.trust.list()[0]
    m.server.revoke(app.id)
    await send('Page.reload',{ignoreCache:true});await pause(450)
    assert.ok(await ready())
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,1)
    await run('window.realFetch=window.fetch;window.attempts=0;window.fetch=(url,req)=>{if(req?.body&&JSON.parse(req.body).action==="send"){window.attempts++;return Promise.resolve(new Response("",{status:403}))}return window.realFetch(url,req)}')
    await run('handoff.cards[0].field.value="Черновик";handoff.cards[0].field.dispatchEvent(new Event("input"));handoff.cards[0].node.querySelector(".hd-send").click()')
    assert.ok(await until('handoff.cards[0].node.textContent.includes("Связь восстановлена")',3500))
    assert.equal(await run('window.attempts'),1)
    assert.equal(await run('handoff.cards[0].field.value'),'Черновик')
    await run('window.fetch=window.realFetch')
    // A Home Screen app on older OS versions can start with an empty cookie jar.
    await send('Network.clearBrowserCookies')
    await run('sessionStorage.clear()')
    await send('Page.reload',{ignoreCache:true});await pause(450)
    assert.ok(await until('!document.querySelector("#gate").hidden&&!document.querySelector("#gate details").hidden',3500))
    await click('#gate summary')
    await run('document.querySelector("#gate input").value='+JSON.stringify(m.link()))
    await click('#gate details button')
    await pause(500)
    assert.ok(await ready())
    assert.equal(m.trust.list().length,2)
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,1)
    console.log('Private HTTPS, voice draft, read-aloud, photo, focus, resume, columns, push subscription and standalone login passed')
  }finally{proxy.close();proxy.closeAllConnections();m.dispose()}
}
module.exports={certificate,check}
