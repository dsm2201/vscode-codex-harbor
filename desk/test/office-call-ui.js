'use strict'
// Use the real phone/session/router/Advisor with an in-process app-server fixture.
const assert=require('node:assert/strict')
module.exports=async({run,click,press,until,shot,output,pause,resize,count,expect,finish})=>{
  const {OfficeVoice}=require('../../lib/officeVoice')
  const original=OfficeVoice.prototype.start
  let allowConnection,instance,device
  const connection=new Promise(resolve=>{allowConnection=resolve})
  let emit,starts=0,stops=0,speech=0
  const heard=[]
  OfficeVoice.prototype.start=function(p){
    assert.equal(p.knowledge,true)
    instance=this.office;device=this.client
    if(starts===2)assert.equal(p.handsFree,true)
    this.create=({receive,dir})=>{
      const threadId='demo-realtime'
      emit=(method,payload)=>receive({method:'thread/realtime/'+method,params:{threadId,...payload}})
      return {send(){},stop:()=>stops++,async call(method,params){
        if(method==='initialize')return {}
        if(method==='account/read')return {account:{type:'chatgpt'}}
        if(method==='config/read')return {config:{}}
        if(method==='thread/start')return {thread:{id:threadId,ephemeral:true,cwd:dir},runtimeWorkspaceRoots:[],instructionSources:[],
          sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'untrusted'}
        if(method==='thread/realtime/start'){
          starts++
          assert.equal(params.initialItems[0].role,'developer')
          assert.match(params.initialItems[0].text,/Ты Харбор/)
          if(starts===2){
            assert.match(params.initialItems[0].text,/Тестослав/)
            assert.match(params.initialItems[0].text,/ракеты из бумаги/)
            assert.doesNotMatch(params.initialItems[0].text,/Антипример/)
            console.log('Personal memory reached the next Realtime call before microphone activation')
          }
          await connection
          emit('sdp',{sdp:'office-answer'});emit('started',{version:'v3'})
          return {}
        }
        if(method==='thread/realtime/appendSpeech'){speech++;heard.push(params.text);return {}}
        throw Error(method)
      }}
    }
    return original.call(this,p)
  }
  await require('./call-ui').simulate(run)
  try{
    await press('Диалог')
    const greeting='Привет! Я Харбор, твой помощник и координатор специалистов. Чем могу помочь?'
    await run('('+function(){
      window.confirm=()=>true
      window.welcomes=[]
      window.captureTimes=[]
      const capture=navigator.mediaDevices.getUserMedia
      navigator.mediaDevices.getUserMedia=(...args)=>{captureTimes.push(performance.now());return capture(...args)}
      RTCPeerConnection.prototype.addTransceiver=function(){
        return {sender:{replaceTrack:async track=>{this.attached=track}}}
      }
      window.synthCalls=0
      speechSynthesis.speak=()=>{synthCalls++}
      const start=window.originalStart=AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start=function(...args){
        if(this.buffer.duration>1){
          const meter=this.context.createAnalyser()
          this.connect(meter)
          const samples=new Float32Array(meter.fftSize)
          const item={mic:!!window.testTrack?.enabled,seconds:this.buffer.duration,peak:0}
          welcomes.push(item)
          const timer=setInterval(()=>{
            meter.getFloatTimeDomainData(samples)
            item.peak=Math.max(item.peak,...samples)
          },40)
          this.addEventListener('ended',()=>{item.end=performance.now();clearInterval(timer)})
        }
        return start.apply(this,args)
      }
    }.toString()+')()')
    const dial='[...document.querySelectorAll("#body button")].find(b=>b.textContent==="Позвонить").click()'
    await run('window.confirm=()=>false')
    await run(dial,true)
    await pause(180)
    assert.ok(await run('!welcomes.length&&!harborCall.active'))
    await run('window.confirm=()=>true')
    await run(dial,true)
    assert.ok(await until('welcomes.length===1',10000),await run('[document.querySelector("#call").innerText,synthCalls]'))
    assert.ok(await until('welcomes[0].peak>0.01',3500))
    assert.equal(await run('welcomes[0].mic||synthCalls>0'),false)
    assert.equal(await run('document.querySelector("#call-answer").textContent'),greeting)
    console.log('Welcome audio before connection',await run('welcomes[0]'))
    assert.ok(await until('!testPeer.remoteDescription&&!captureTimes.length',2000))
    allowConnection()
    assert.ok(await until('!!testPeer.remoteDescription&&!captureTimes.length',3000))
    await run('testPeer.channel.onopen();testPeer.onconnectionstatechange()')
    assert.ok(await until('harborOffice.active&&testPeer?.remoteDescription?.sdp==="office-answer"&&window.testTrack?.enabled',12000),
      await run('document.querySelector("#body").innerText'))
    assert.ok(await run('captureTimes.length===1&&captureTimes[0]>welcomes[0].end&&testPeer.attached===testTrack'))
    assert.equal(await run('document.querySelector("#call-title").textContent'),'Оркестратор')
    assert.ok(await until('document.querySelector("#call-points").children.length>1'))
    assert.ok(await until('document.querySelector("#call-detail").textContent.includes("Память включена · пока нет записей")',4500))
    await click('#call-map')
    assert.ok(await run('document.querySelector("#call-scene").hidden&&testTrack.enabled&&harborOffice.active'))
    await click('#call-map')
    await resize(390,true,844)
    await click('#call-fold')
    assert.ok(await run('document.querySelector("#dialog").open&&!document.querySelector("#call").open&&testTrack.enabled'))
    await press('К звонку')
    assert.ok(await until('document.querySelector("#call").open'))
    assert.equal(await run('welcomes.length'),1)
    assert.equal(speech,0)
    emit('transcript/done',{role:'user',text:'Меня зовут Тестослав'})
    emit('transcript/done',{role:'assistant',text:'Меня зовут Антипример'})
    await instance.personal.pending
    const worker=instance.personal.specialist,models=instance.models
    let requests=0
    worker.run=async arg=>{
      requests++
      assert.deepEqual(JSON.parse(arg.prompt.split('\n').at(-1)).offered,[{source:0,text:'По выходным я делаю ракеты из бумаги'}])
      return {changes:[{source:0,kind:'interest',action:'add',target:-1}]}
    }
    instance.models=async()=>[{model:'mobile-test',efforts:['low']}]
    emit('transcript/done',{role:'user',text:'По выходным я делаю ракеты из бумаги.'})
    await instance.personal.pending
    // The voice handler selects fragments after the short storage read.
    await new Promise(resolve=>setImmediate(resolve))
    await worker.pending
    instance.models=models
    assert.equal(requests,1)
    assert.ok(await until('document.querySelector("#call-detail").textContent.includes("сохранено 2")',5000))
    assert.equal(speech,0)
    assert.ok(await run('testTrack.enabled&&document.querySelector("#call-action").hidden'))
    emit('transcript/done',{role:'user',text:'Проверь сеть'})
    const message={item:{type:'handoff_request',handoff_id:'request',item_id:'item',input_transcript:'Проверь сеть'}}
    emit('itemAdded',message);emit('itemAdded',message)
    assert.ok(await until('!document.querySelector("#call-action").hidden',6000),
      await run('document.querySelector("#call").innerText'))
    assert.ok(await until('document.querySelector("#call-points").innerText.includes("Проверить сеть")',3000))
    assert.equal(speech,1)
    await pause(900)
    await shot(output+'-office-call',390,844)
    await resize(320,true,568)
    await pause(250)
    assert.ok(await run('(()=>{const d=document.querySelector("#call"),a=document.querySelector("#call-action"),b=document.querySelector("#call-end");return d.scrollHeight<=d.clientHeight+1&&a.getBoundingClientRect().bottom<=b.getBoundingClientRect().top})()'))
    await resize(390,true,844)
    await click('#call-action')
    await expect('Отправить · Сеть')
    assert.equal(count(),1)
    await press('Отправить')
    assert.ok(await until('document.querySelector("#call-status").textContent==="Жду специалиста"',5500))
    assert.equal(count(),2)
    assert.ok(await run('testTrack.enabled&&document.querySelector("#call").open'))
    await click('#call-fold')
    finish()
    await expect('Станция доступна')
    assert.ok(await until('!!document.querySelector(".of-answer table td")'))
    await press('Диалог')
    assert.ok(await until('!!document.querySelector(".of-proposal table td")'))
    assert.ok(await until('document.querySelector("#call-answer").textContent.includes("Станция доступна")',5000))
    assert.equal(speech,2)
    assert.match(heard[1],/Станция доступна/)
    assert.doesNotMatch(heard[1],/[|*]/)
    await shot(output+'-office-report',390,844)
    await press('К звонку')
    // The test peer accepts speech but sends no audio. The result remains reachable.
    assert.ok(await until('!document.querySelector("#call-action").hidden&&document.querySelector("#call-action").textContent==="К ответу"',10500))
    await click('#call-action')
    await expect('Станция доступна')
    await press('К звонку')
    assert.equal(speech,2)
    emit('itemAdded',{item:{type:'handoff_request',handoff_id:'follow',item_id:'follow-up',input_transcript:'Какой итог проверки?'}})
    await pause(600)
    assert.deepEqual(heard.slice(2),['Уточнение получено'])
    emit('transcript/done',{role:'user',text:'Харабор, заверши звонок'})
    assert.ok(await until('testTrack.stopped&&testPeer.closed&&!harborCall.active&&!harborOffice.active',4500))
    assert.equal(starts,1);assert.equal(stops,1);assert.equal(count(),2)
    assert.ok(await run('!document.querySelector("#call-points").children.length'))
    await press('Диалог')
    await click('.of-options summary')
    const auto='[aria-label="Автоотправка в звонке"]'
    assert.equal(await run('document.querySelector('+JSON.stringify(auto)+').checked'),false)
    await click(auto)
    assert.ok(await run('document.querySelector('+JSON.stringify(auto)+').checked'))
    await shot(output+'-dispatch',390,844)
    // Simulate a launch without audio permission (for example via a shortcut).
    await run('('+function(){
      window.nativeContext=AudioContext
      window.AudioContext=class extends nativeContext{
        constructor(){super();this.suspend()}
        resume(){return window.enableSound?super.resume():Promise.reject(Error('gesture required'))}
      }
    }.toString()+')()')
    await press('Позвонить')
    assert.ok(await until('document.querySelector("#call-status").textContent==="Включите звук"',6000))
    assert.ok(await until('welcomes.length===1&&captureTimes.length===1&&!!testPeer.remoteDescription&&!document.querySelector("#call-action").hidden',4000))
    await run('window.enableSound=true;document.querySelector("#call-action").click()',true)
    assert.ok(await until('harborOffice.active&&captureTimes.length===2&&testTrack.enabled',12000))
    assert.ok(await until('document.querySelector("#call-detail").textContent.includes("Память включена · загружено 2")',4500))
    assert.equal(await run('welcomes.length===2&&welcomes[1].peak>0.01&&!synthCalls&&captureTimes[1]>welcomes[1].end'),true)
    emit('itemAdded',message);emit('itemAdded',message)
    assert.ok(await until('document.querySelector("#call-status").textContent==="Жду специалиста"',6000),heard.join(' '))
    assert.equal(count(),3)
    assert.match(heard.at(-1),/Поручение принято/)
    finish()
    assert.ok(await until('document.querySelector("#call-answer").textContent.includes("Станция доступна")',6000))
    assert.match(heard.at(-1),/Станция доступна/)
    await click('#call-end')
    assert.ok(await until('!harborCall.active&&!harborOffice.active',4500))
    assert.equal(starts,2);assert.equal(count(),3)
    instance.handsFree=id=>id===device
    assert.ok(await until('document.querySelector(".of-options").textContent.includes("Режим без кнопок")',8000))
    await run('window.confirm=()=>false')
    await run(dial,true)
    assert.ok(await until('welcomes.length===3&&welcomes[2].peak>0.01',3500))
    await click('#call-end')
    await pause(350)
    assert.ok(await run('!harborCall.active&&captureTimes.length===2'))
    assert.equal(starts,3)
    console.log('Trusted hands-free dial, no capture during welcome or after early hang up')
    console.log('Opt-in Realtime dispatch, duplicate event, automatic result and hang up passed')
    console.log('Office WebRTC, live search, graph toggle, fold, explicit proposal, no resend, hang up passed')
  }finally{
    allowConnection()
    OfficeVoice.prototype.start=original
    if(instance)delete instance.handsFree
    await run('window.confirm=()=>true')
    await run('if(window.nativeContext)window.AudioContext=window.nativeContext')
    await run('if(window.originalStart)AudioBufferSourceNode.prototype.start=window.originalStart')
    await run('harborCall.stop();delete navigator.wakeLock;window.RTCPeerConnection=window.savedPeer;navigator.mediaDevices.getUserMedia=window.savedMedia')
  }
}
