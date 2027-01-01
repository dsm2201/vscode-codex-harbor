'use strict'
// Real rendering, isolated credentials, synthetic machines and data.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const chrome=['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].flatMap(rel=>[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean).map(root=>path.join(root,rel))).find(fs.existsSync)
if(!chrome)throw Error('Use Chrome or Edge for the UI tests')
const processChrome=spawn(chrome,['--headless=new','--hide-scrollbars','--remote-debugging-pipe','--no-default-browser-check','--no-first-run','--disable-extensions','--disable-background-networking','--disable-sync','--disable-component-update','--user-data-dir='+fs.mkdtempSync(path.join(require('node:os').tmpdir(),'harbor-storage-chrome-')),'about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe'],windowsHide:true});
const pending=new Map();let seq=0,buf='',ses, logs=[];processChrome.stderr.resume();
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

async function run(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},ses);if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);return r.result.value;}
const {decorate}=require("../lib/harbor");
const read=name=>fs.readFileSync(path.join(__dirname,"../ui",name),"utf8");
const out=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"harbor-storage-ui-"));
const gb=1024**3;
const hosts=[{name:"Рабочий ПК",local:true,id:"local"},{name:"Студия",id:"studio"},{name:"Ноутбук",id:"portable"}];
const report=(i)=>({
    system:"C:",target:"E:",choices:["D:","E:"],source:"C:",disks:[],
    drives:[{drive:"C:",total:[237,112,276][i]*gb,free:[78,10.4,150][i]*gb},
        {drive:"E:",total:300*gb,free:154*gb},{drive:"D:",total:400*gb,free:210*gb}],
    top:["Проект интерфейса","Резервное копирование","Настройка рабочего места","Восстановление чата","Сборка приложения","Проверка уведомлений"]
        .map((title,i)=>({title,archive:i===0||i===3,size:[1.78,.11,.08,.07,.058,.02][i]*gb})),
    groups:{active:.3*gb,archive:1.85*gb,codex:1.31*gb,extensions:2.33*gb,web:1.41*gb,packages:.57*gb,editor:.29*gb},
    week:.29*gb,month:null,total:8.06*gb,eligible:1.85*gb,allocationOK:true,cleanable:32*1024**2
});
async function check(){
    const {targetId}=await send("Target.createTarget",{url:"about:blank"});
    ({sessionId:ses}=await send("Target.attachToTarget",{targetId,flatten:true}));
    await send("Runtime.enable");
    const mock=()=>{
        window.sent=[];
        window.acquireVsCodeApi=()=>({postMessage:event=>sent.push(event.msg),getState:()=>null,setState:()=>{}});
    };
    const css=":root{--vscode-editor-background:#141617;--vscode-descriptionForeground:#9ca7ac;--vscode-foreground:#e0e5e6;--vscode-font-size:14px;--vscode-font-family:Segoe UI;--vscode-dropdown-background:#202324;--vscode-dropdown-foreground:#eceeef;--vscode-textLink-foreground:#63d5bf;--vscode-editorWarning-foreground:#efae47}";
    const base=read("health.html").replaceAll("@nonce@","demo").replaceAll("@origin@","'nonce-demo'")
        .replace('<link rel="stylesheet" href="@css@">',()=>'<style nonce="demo">'+css+read("health.css")+'</style>')
        .replace('src="@js@">',()=>">"+read("health.js")).replace('src="@storage@">',()=>">"+read("health.storage.js"));
    const html=decorate(base,"devices","test")
        .replace("<body>",'<body class="vscode-dark"><script nonce="demo">('+mock+')()</script>');
    const viewport=(width,height)=>send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await viewport(940,1380);
    const {frameTree}=await send("Page.getFrameTree");
    await send("Page.setDocumentContent",{frameId:frameTree.frame.id,html});
    assert.equal(await run("document.title"),"Компьютеры");
    assert.equal(await run("document.querySelector('#storageTab').click(); sent.at(-1)?.op"),"scan");
    const update=data=>run("window.dispatchEvent(new MessageEvent('message',{data:"+JSON.stringify({kind:"storage",...data})+"}))");
    await update({start:hosts});
    for(const [i,h] of hosts.entries())await update({id:h.id,view:report(i)});
    assert.equal(await run("document.querySelectorAll('.diskHost').length"),3);
    await run("document.querySelector('.diskHost.critical').click()");
    assert.ok(await run("document.querySelector('#storage').innerText.includes('Студия')"));
    assert.ok(await run("document.querySelector('#storage').getBoundingClientRect().height>600"));
    const capture=async name=>{
        assert.equal(await run("document.documentElement.scrollWidth<=innerWidth"),true);
        assert.equal(await run("document.querySelectorAll('dialog[open], [aria-modal=true]').length"),0);
        const {data}=await send("Page.captureScreenshot",{format:"png",captureBeyondViewport:true});
        fs.writeFileSync(path.join(out,name+".png"),Buffer.from(data,"base64"));
    };
    await capture("storage");
    await viewport(380,940);await capture("narrow");
    assert.deepEqual(await run("document.querySelector('[data-storage=compress]').click(); sent.at(-1)"),{action:"storage",op:"compress",id:"studio"});
    await update({id:"studio",cancelled:true});
    const v=report(1);v.top[0].title="<img src=x onerror=alert(1)>";
    v.writers={count:4,editor:true,codex:true,clients:2};
    await update({id:"studio",view:v});
    assert.equal(await run("document.querySelector('[data-storage=move]').disabled"),true);
    assert.equal(await run("document.querySelector('[data-storage=compress]').disabled"),false);
    assert.equal(await run("document.querySelector('.chatSize img')"),null);
    assert.equal(await run("document.querySelector('#healthTab').click(); document.querySelector('#storage').hidden"),true);
    assert.deepEqual(logs,[]);
    console.log("PASS storage UI: title, content, status, scope, safe rendering, wide/narrow, no overlays or console errors",out);
}
check().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>send("Browser.close",{},null));
