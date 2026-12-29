'use strict';
// Browser smoke test of the actual panel with synthetic local data. No SSH or VS Code needed.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const {createStore,evolve}=require('../lib/store');
const {view}=require('../lib/view');
const {compact}=require('../lib/mesh');
const {setTimeout:wait}=require('node:timers/promises');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'scs-panel-'));
const chrome=process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const store=createStore(tmp);store.configure('work-pc',['home-pc','notebook','studio']);
for(let i=0;i<13;i++) {
  const title=i===0?'Бот · проверка платежей':i===1?'Фото · сравнение вариантов':'Проект '+i;
  store.save(evolve({id:i?'example-'+i:'share-codex-skills',title,
    description:i?'Сравнение версий проекта и журнал локальных изменений.':'Повторное подтверждение и проверка получателя в Telegram.',
    body:'Сверь идентификатор операции и валюту кошелька. Сохрани ключ операции до отправки.\n\nСымитируй два одинаковых подтверждения. Сравни итоговый баланс и число записей в журнале.',
    sources:[{device:'work-pc',path:'D:\\Projects\\Example\\Проверки',kind:'Рабочая папка'}]},'work-pc','Добавлен тест повтора события'),null);
}
const snap=store.snapshot();store.remember([{...compact(snap),device:'home-pc'}]);
const state=view(store,{failures:[{peer:'notebook',error:'Нет связи по SSH'}]});
const ui=path.join(__dirname,'..','ui');
const data='const sentMessages=[];function acquireVsCodeApi(){return {getState:()=>null,setState:()=>{},postMessage:m=>sentMessages.push(m)}};'+
  'window.addEventListener("load",()=>window.postMessage('+JSON.stringify({type:'state',data:state})+',"*"));';
const html=fs.readFileSync(path.join(ui,'index.html'),'utf8').replaceAll('%CSP%','file:').replaceAll('%NONCE%','test123')
  .replaceAll('%STYLE%',pathToFileURL(path.join(ui,'style.css')).href).replaceAll('%SCRIPT%',pathToFileURL(path.join(ui,'panel.js')).href)
  .replace('<script nonce=', '<script nonce="test123">'+data+'</script><script nonce=');
fs.writeFileSync(path.join(tmp,'ui.html'),html);
const child=spawn(chrome,['--user-data-dir='+path.join(tmp,'browser'),'--headless=new','--disable-background-networking','--disable-component-update','--no-default-browser-check','--no-first-run','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1',pathToFileURL(path.join(tmp,'ui.html')).href],{windowsHide:true,stdio:'ignore'});
let ws;
async function run(){
  const portFile=path.join(tmp,'browser','DevToolsActivePort');
  for(let i=0;i<100&&!fs.existsSync(portFile);i++)await wait(100);
  const port=fs.readFileSync(portFile,'utf8').split('\n')[0].trim();
  const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
  const calls=new Map();let n=0;
  ws.onmessage=e=>{const r=JSON.parse(e.data);if(calls.has(r.id)){calls.get(r.id)(r);calls.delete(r.id);}};
  await new Promise((ok,fail)=>{ws.onopen=ok;ws.onerror=fail;});
  function send(method,params={}){return new Promise((ok,fail)=>{
    const id=++n;const timer=setTimeout(()=>fail(new Error(method+' timeout')),5000);
    calls.set(id,r=>{clearTimeout(timer);if(r.error)fail(Error(r.error.message));else ok(r.result);});
    ws.send(JSON.stringify({id,method,params}));
  });}
  async function js(expression){
    const r=await send('Runtime.evaluate',{expression,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
    return r.result.value;
  }
  for(let i=0;i<60&&!await js('document.querySelector("h1")!==null');i++)await wait(100);
  assert.equal(await js('document.querySelectorAll(".machine").length'),4);
  for(const width of [1180,720,355]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
    assert.equal(await js('document.documentElement.scrollWidth<=innerWidth'),true,'overflow '+width);
    if(process.env.SCS_SCREENSHOTS){
      const shot=await send('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(process.env.SCS_SCREENSHOTS,'panel-'+width+'.png'),Buffer.from(shot.data,'base64'));
    }
  }
  assert.equal(await js('get("query").value="Telegram";get("query").oninput({target:get("query")});get("count").textContent'),'1 / 13');
  assert.equal(await js('document.querySelector(".token").click();sentMessages.at(-1).id'),'share-codex-skills');
  assert.equal(await js('get("sync").click();sentMessages.at(-1).type'),'sync');
  assert.equal(await js('document.querySelectorAll(".machine")[2].click();get("count").textContent'),'0 / 13');
  assert.equal(await js('get("all").click();get("count").textContent'),'1 / 13');
  console.log('Panel OK: 1180px, 720px, 355px, search, copy, sync, device filter');
  await send('Browser.close');
}
run().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{
  if(ws?.readyState===1) ws.send(JSON.stringify({id:9000,method:"Browser.close"})); ws?.close();
  for(let i=0;i<30&&child.exitCode===null;i++)await wait(100); if(child.exitCode===null)child.kill(); await wait(300);
  if(path.dirname(tmp)===path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('scs-panel-'))fs.rmSync(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:200});
});
