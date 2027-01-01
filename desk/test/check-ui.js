'use strict'
// Real browser against the loopback mock only. No Handoff configuration is loaded.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const chrome=['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].flatMap(rel=>[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean).map(root=>path.join(root,rel))).find(fs.existsSync)
if(!chrome)throw Error('Use Chrome or Edge for the UI tests')
const mobile=require('./mobile-ui'),certificate=mobile.certificate()
const processChrome=spawn(chrome,['--headless=new','--ignore-certificate-errors-spki-list='+certificate.pin,'--remote-debugging-pipe','--no-default-browser-check','--no-first-run','--disable-extensions','--disable-background-networking','--disable-sync','--disable-component-update','--user-data-dir='+fs.mkdtempSync(path.join(require('node:os').tmpdir(),'desk-chrome-')),'about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe'],windowsHide:true});
const pause=ms=>new Promise(r=>setTimeout(r,ms)),pending=new Map();let seq=0,buf='',ses, logs=[];
processChrome.stdio[4].setEncoding('utf8');
processChrome.stdio[4].on('data',d=>{
  let lines=(buf+d).split('\0');buf=lines.pop();
  for(let l of lines){
    const m=JSON.parse(l);if(m.id && pending.has(m.id)){const r=pending.get(m.id);pending.delete(m.id);m.error?r[1](Error(m.error.message)):r[0](m.result)}
    if(m.method==='Runtime.exceptionThrown')logs.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)
    if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')logs.push('console.error')
  }
});
function send(method,params={},sessionId=ses){
 const id=++seq;return new Promise((ok,no)=>{pending.set(id,[ok,no]);processChrome.stdio[3].write(JSON.stringify({id,method,params,sessionId:sessionId||undefined})+'\0')});
}

async function run(expression,userGesture=false){const r=await send('Runtime.evaluate',{expression,userGesture:userGesture===true,returnByValue:true,awaitPromise:true},ses);if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);return r.result.value;}
async function resize(width,dark=false,height=880){
 await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:dark?'dark':'light'}]}); await pause(125)
}
async function shot(name,width,h){
 const frame=await send('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width,height:h,scale:1},captureBeyondViewport:true});fs.writeFileSync(name+'.png',Buffer.from(frame.data,'base64'));
}
// Both manual and automatic calls wait for several real polling intervals.
// If the browser dies, pending CDP promises can otherwise leave the mock server alive.
const timer=setTimeout(()=>{
 console.error('Browser fixture timed out')
 processChrome.kill()
 process.exit(2)
},120000);
(async()=>{
 const {targetId}=await send('Target.createTarget',{url:'about:blank'});ses=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
 await send('Page.enable');await send('Runtime.enable');

const {serverFor,random}=require('../server')
const {create,user,bot}=require('./fixture')
const desk=create(), storage=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'desk-ui-test-'))
const config=[
 ['Собрать рабочее пространство','Можешь добавить в чаты колонки, фокус и настройку ширины?','**Колонки готовы.** Теперь ширину можно менять прямо на рабочем экране.','Попробуй потянуть границу между двумя чатами. Если нужно читать только один диалог, дважды нажми на его заголовок.','Добавь ещё и привязку к краям.','Готово. При перемещении показываю линию привязки и размер карточки. Удерживай **Alt** для точной подгонки.'],
 ['События в календаре','Как теперь выглядит расписание?','Собрал **календарь на неделю**. Сегодняшний день выделен, а у каждой встречи видно время начала.','Добавил фильтры по проектам и короткий список ближайших встреч.','Класс. Проверь мобильную вёрстку.','Сейчас проверяю ширину экрана от 360 до 430 пикселей. Уже поправил заголовки воскресенья и понедельника.'],
 ['Проверить синхронизацию','Что получилось при повторном запуске?','После перезагрузки приложение продолжило **с последнего сохранённого шага**.','Все три устройства отработали без потери сообщений.','Запусти проверку ещё раз и сравни время.','Второй прогон занял 12 секунд. Большую часть времени ушло на первое подключение к удалённой машине.']
]
for(const [i,h] of [...desk.hosts.values()].entries()){
  const [name,a,b,c,d,e]=config[i]
  h.bridge.thread.name=name
  h.bridge.thread.cwd='D:/work/'+['Handoff','Planner','Connect'][i]
  h.bridge.turns=[{id:'three',status:'completed',items:[user('a',d),bot('b',e)]},{id:'two',status:'completed',items:[user('a',a),bot('b',b),bot('c',c)]}]
}
const mockServer=serverFor(desk,storage)
await new Promise(r=>mockServer.listen(0,'127.0.0.1',r));mockServer.unref()
const origin='http://127.0.0.1:'+mockServer.address().port
const grant=random(),instance=mockServer.instance
const output=path.join(storage,'shot')
fs.writeFileSync(path.join(storage,'grant-'+grant),instance,{flag:'wx'})
await resize(1440,true,900)
await send('Page.navigate',{url:origin+'/#'+grant})
const until=async(e,limit=12000)=>{
 const deadline=Date.now()+limit
 while(Date.now()<deadline){
   if(await run(e))return true
   await pause(180)
 }
 return false
}
const ready=()=>until('document.querySelectorAll(".hd-card textarea:not(:disabled)").length===3',14500)
const info=async title=>console.log(title, await run('({gate:!document.querySelector("#gate").hidden,status:document.querySelector("#devices").textContent,authenticated:!location.hash,wide:document.body.scrollWidth>innerWidth,cards:window.handoff?.cards.map(c=>[c.node.dataset.host,c.log.querySelectorAll("article").length,c.field.disabled,c.node.hidden,c.node.clientWidth,c.log.clientHeight,c.log.scrollWidth-c.log.clientWidth,c.log.scrollHeight-c.log.scrollTop-c.log.clientHeight])})'))

if(!await ready())throw Error('Missing fixture')
const b=desk.hosts.get('m1').bridge
const click=(s)=>run('document.querySelector('+JSON.stringify(s)+').click()')
const type=(i,text)=>run('(()=>{const f=handoff.cards['+i+'].field;f.focus();f.value='+JSON.stringify(text)+';f.dispatchEvent(new Event("input",{bubbles:true}))})()')
const press=key=>send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key})
await type(1,'И проверь ещё альбомную ориентацию.')
await press('Enter')
await pause(320)
if(!b.calls.some(c=>c.method==='turn/start'))throw Error("No send")
b.notify('item/started',{turnId:'newturn',item:user('u','И проверь ещё альбомную ориентацию.')})
b.notify('item/agentMessage/delta',{turnId:'newturn',itemId:'bot',delta:'Проверяю поворот экрана…'})
assert.ok(await until('handoff.cards[1].log.textContent.includes("Проверяю поворот экрана…")',3000))
await run('window.beforeDelta=handoff.cards[1].log.querySelector("article")')
b.notify('item/agentMessage/delta',{turnId:'newturn',itemId:'bot',delta:' Готово.'})
assert.ok(await until('handoff.cards[1].log.textContent.includes("Проверяю поворот экрана… Готово.")',3000))
assert.ok(await run('window.beforeDelta===handoff.cards[1].log.querySelector("article")'))
assert.equal(await run('handoff.cards[1].log.querySelectorAll("[data-message=\\"newturn/bot\\"]").length'),1)
console.log("Compact text updates, one live message, stable history passed")
await shot(output,1440,900)
console.log(output+'.png')
b.notify('item/commandExecution/requestApproval',{turnId:'newturn',command:'git status',cwd:b.thread.cwd},98)
assert.ok(await until('!!document.querySelector(".action-hint button")',2500))
await click('.action-hint button')
b.notify('serverRequest/resolved',{requestId:98})
assert.ok(await until('!document.querySelector("dialog").open&&!document.querySelector(".action-hint button")',2500))
assert.equal(b.writes.length,0)
console.log('An externally resolved approval closes its own dialog without an answer')
b.notify('item/commandExecution/requestApproval',{turnId:'newturn',command:'git status',cwd:b.thread.cwd},99)
if(!await until('!!document.querySelector(".action-hint button")',1800))throw Error("no review")
await click('.action-hint button')
await click('dialog .primary')
await pause(300)
console.log('review',b.writes[0]?.result?.decision,'draft cleared',await run("handoff.cards[1].field.value.length===0"))
if(b.writes[0]?.result?.decision!=='accept')throw Error('approval not sent')
await type(1,'Проверь шрифты')
await press('Enter')
await pause(350)
assert.ok(b.calls.some(c=>c.method==='turn/steer'))
b.notify('turn/completed',{turn:{id:'newturn',status:'completed',items:[bot('bot','Всё готово.')]}})
await pause(200)
await type(0,'Тестовый черновик')
await click('.thread-pick')
await pause(150)
await click('.threads button.thread:last-child')
await pause(240)
await click('.thread-pick')
await pause(170)
await click('.threads button.thread:first-child')
await pause(240)
assert.ok(await run('handoff.cards[0].field.value.length>0'))
await resize(1366,false,720)
await click('[data-mode=desk]')
await pause(280)
await shot(output+'-light',1366,720)
await info('panels')
await click('[data-mode=columns]')
await resize(1440,true,900)

if(!await ready())throw Error('Missing fixture')

const bounds=s=>run('(()=>{let n=document.querySelector('+JSON.stringify(s)+');let b=n.getBoundingClientRect();return [Math.round(b.x+b.width/2),Math.round(b.y+b.height/2),b.width,b.height]})()')
const rect=()=>run('handoff.cards.map(c=>[c.node.offsetLeft,c.node.offsetTop,c.node.offsetWidth,c.node.offsetHeight])')
const drag=async(a,b)=>{
 const fire=(type,x,y,buttons)=>send('Input.dispatchMouseEvent',{type,x,y,button:buttons||type==='mouseReleased'?'left':'none',buttons,clickCount:1})
 await fire('mouseMoved',a[0],a[1],0)
 await fire('mousePressed',a[0],a[1],1)
 for(let i=1;i<=8;i++)await fire('mouseMoved',a[0]+(b[0]-a[0])*i/8,a[1]+(b[1]-a[1])*i/8,1)
 await fire('mouseReleased',b[0],b[1],0);await pause(150)
}
const orig=await rect(),sep=await bounds('.hd-divider')
await drag(sep,[sep[0]+68,sep[1]])
const wider=await rect()
await click('[data-action=edit]')
const beforeResize=await rect()
const edge=await bounds('[data-id="0"].hd-card .hd-edge[data-side="e"]')
await drag(edge,[edge[0]-95,edge[1]])
const narrow=await rect()
await click('[data-action=undo]')
const undone=await rect()
await click('[data-action=redo]')
const redone=await rect()
const p1=await bounds('.hd-card[data-id="0"]'),p2=await bounds('.hd-card[data-id="1"]')
await drag(p1,[p2[0],p2[1]-p2[3]/2+20])
const docked=await rect()
await click('[data-action=save]')
const saved=await rect()
await click('.hd-card[data-id="1"] .hd-zoom')
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'})
const restored=await rect()
await send('Page.reload',{ignoreCache:true});await pause(500);await ready()
const reloaded=await rect()
assert.ok(wider[0][2]>orig[0][2]+40)
assert.ok(narrow[0][2]<beforeResize[0][2]-70)
assert.deepEqual(undone,beforeResize)
assert.deepEqual(redone,narrow)
assert.equal(docked[0][0],docked[1][0])
assert.ok(docked[0][1]+docked[0][3]<docked[1][1])
assert.deepEqual(restored,saved)
assert.deepEqual(reloaded,saved)
console.log('Resize, undo, redo, magnetic docking, focus, Esc and reload passed')
mockServer.close()
mockServer.closeAllConnections()
await mobile.check({tls:certificate.tls,send,run,click,resize,ready,until,shot,output,storage,pause})
await send('Page.navigate',{url:'about:blank'})
await until('location.href==="about:blank" && document.readyState==="complete"')
const home=suffix=>fs.readFileSync(path.resolve(__dirname,'../../ui/desk.home.'+suffix),'utf8')
const body=home('html').split('<body>')[1].split('</body>')[0]
await resize(410,true,820)
await run('document.body.innerHTML='+JSON.stringify(body)+';document.head.appendChild(document.createElement("style")).textContent='+JSON.stringify(home('css'))+';true')
await run('window.sent=[];window.acquireVsCodeApi=()=>({postMessage:m=>sent.push(m)});'+home('js')+'\n;true')
const dispatch=data=>run('window.dispatchEvent(new MessageEvent("message",{data:'+JSON.stringify(data)+'}))')
await dispatch({type:'history',loading:false,data:[],name:'Local'})
await run('document.getElementById("archive").click()')
assert.equal(await run('sent.at(-1).type'),'archiveOpen')
await dispatch({type:'archiveHosts',hosts:[{id:'one',name:'One'}]})
assert.equal(await run('sent.at(-1).type'),'archiveFind')
await dispatch({type:'archiveHit',item:{machine:'One',project:'Test',prior:true,title:'One <img src=x>',events:[{kind:'prior',at:Date.now()}],token:'one'}})
await dispatch({type:'archiveDone',count:1,more:false,failed:[]})
assert.ok(await run('!document.querySelector("#hits img") && document.querySelector("#hits").innerText.includes("В прежних")'))
await run('document.querySelector("#hits button").click()')
assert.equal(await run('sent.at(-1).type'),'archiveRead')
await dispatch({type:'archivePage',token:'one',messages:[{user:false,text:'Last <script>'}],more:true})
assert.ok(await run('document.querySelector("#memoryText").innerText.includes("Last <script>") && !document.querySelector("#memoryText script")'))
await run('document.querySelector("#olderMemory").click()')
assert.equal(await run('sent.at(-1).older'),true)
await dispatch({type:'archivePage',token:'one',older:true,messages:[{user:true,text:'First'}],more:false})
assert.ok(await run('document.querySelector("#memoryText article").innerText.includes("First")'))
await run('document.querySelector("#leaveMemory").click()')
await until('sent.at(-1).type==="archiveClose" && !document.querySelector("#memoryText").textContent')
console.log('Archive picker, transition, text only preview, older messages and close passed')

 assert.deepEqual(logs,[])
})().catch(err=>{console.error(err);process.exitCode=1}).finally(()=>{clearTimeout(timer);send('Browser.close',{},null).catch(()=>{});setTimeout(()=>{if(processChrome.exitCode===null)processChrome.kill()},1200).unref()});
