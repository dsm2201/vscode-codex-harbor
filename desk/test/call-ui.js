'use strict'
const assert=require('node:assert/strict')
module.exports=async({bridge,run,click,resize,until,shot,output,pause})=>{
  const original=bridge.call
  const actions=[]
  let status={live:true,user:'Как идёт проверка?',assistant:'Проверяю. Скажу, когда закончу.'}
  bridge.call=async(method,p)=>{
    if(method!=='handoff/voice')return original(method,p)
    actions.push(p.op)
    if(p.op==='check')return {voice:1}
    if(p.op==='start')return {sdp:'test-answer'}
    if(p.op==='stop')return {stopped:true}
    return status
  }
  await module.exports.simulate(run)
  try{
    await click('.hd-card .call-phone')
    assert.ok(await run('document.title==="Codex Harbor"&&document.querySelector("#call").open&&document.querySelector("#call-name").textContent==="Разговор с Harbor"'))
    assert.ok(await until('document.querySelector("#call-status").textContent==="Слушаю"&&!!document.querySelector("#call-answer").textContent'),await run('document.querySelector("#toast").textContent'))
    assert.equal(await run('testTrack.enabled&&testPeer.remoteDescription.sdp==="test-answer"'),true)
    assert.equal(await run('awake'),1)
    await shot(output+'-call',390,844)
    assert.ok(await run('document.querySelector("#call-scene").clientWidth===document.querySelector("#call").clientWidth&&document.querySelector("#call-scene").clientHeight===390'))
    assert.ok(await run('document.querySelector("#call-points").children.length===3&&document.querySelector("#call-wave").width>1'))
    await click('#call-map')
    assert.ok(await run('document.querySelector("#call-scene").hidden&&!document.querySelector("#call-points").children.length&&testTrack.enabled&&!testPeer.closed'))
    await click('#call-map')
    assert.ok(await run('!document.querySelector("#call-scene").hidden&&testTrack.enabled'))
    await click('#call-mute')
    assert.equal(await run('testTrack.enabled'),false)
    await click('#call-mute')
    await run('testPeer.channel.onmessage({data:JSON.stringify({type:"output_transcript.added"})})')
    assert.equal(await run('document.querySelector("#call-status").textContent'),'Говорю')
    status={...status,activity:'command'}
    bridge.notify('turn/started',{turn:{id:'voice-test'}})
    assert.ok(await until('document.querySelector("#call-status").textContent==="Выполняю команду"',5500),
      JSON.stringify([actions,await run('[harborCall.active,document.querySelector("#call-status").textContent,document.querySelector("#toast").textContent,handoff.cards[0].node.className]')]))
    await resize(1280,false,800)
    await shot(output+'-call-wide',1280,800)
    await resize(390,true,844)
    const written=bridge.writes.length
    bridge.notify('item/commandExecution/requestApproval',{turnId:'voice-test',command:'git status',cwd:bridge.thread.cwd},197)
    assert.ok(await until('!testTrack.enabled&&!document.querySelector("#call-action").hidden'))
    await click('#call-action')
    assert.ok(await until('document.querySelector("dialog").open&&!document.querySelector("#call").open'))
    bridge.notify('serverRequest/resolved',{requestId:197})
    assert.ok(await until('!document.querySelector("dialog").open&&testTrack.enabled',5000))
    assert.equal(bridge.writes.length,written)
    await click('.call-bar button')
    await click('#call-fold')
    assert.equal(await run('!!document.querySelector(".call-bar:not([hidden])")&&testTrack.enabled'),true)
    await click('.call-bar button')
    await click('#call-end')
    assert.ok(await until('testTrack.stopped&&testPeer.closed&&!harborCall.active'))
    await pause(160)
    assert.equal(actions.filter(a=>a==='start').length,1)
    assert.equal(actions.filter(a=>a==='stop').length,1)
    bridge.notify('turn/completed',{turn:{id:'voice-test',status:'completed',items:[]}})
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,0)
    await click('.hd-card .call-phone')
    assert.ok(await until('harborCall.active&&testPeer.connectionState==="connected"&&!testPeer.closed'))
    await run('window.dispatchEvent(new Event("pagehide"))')
    assert.ok(await until('testTrack.stopped&&testPeer.closed&&!harborCall.active'))
    await pause(180)
    await click('.hd-card .call-phone')
    assert.ok(await until('harborCall.active&&testPeer.connectionState==="connected"&&!testPeer.closed'))
    await run('testPeer.connectionState="disconnected";testPeer.onconnectionstatechange()')
    assert.equal(await run('testTrack.enabled'),false)
    await run('testPeer.connectionState="failed";testPeer.onconnectionstatechange()')
    assert.ok(await until('testTrack.stopped&&testPeer.closed&&!harborCall.active'))
    await pause(180)
    assert.equal(actions.filter(a=>a==='start').length,3)
    assert.equal(actions.filter(a=>a==='stop').length,3)
    assert.equal(bridge.calls.filter(c=>c.method==='turn/start').length,0)
    assert.equal(await run('awake'),0)
    await run('navigator.mediaDevices.getUserMedia=()=>new Promise(resolve=>window.releaseMic=resolve)')
    await click('.hd-card .call-phone')
    assert.ok(await until('!!window.releaseMic'))
    await click('#call-end')
    await run('releaseMic({getTracks:()=>[{stop(){window.released=true}}]})')
    assert.ok(await until('window.released&&awake===0&&!harborCall.active'))
    assert.equal(actions.filter(a=>a==='start').length,3)
    assert.equal(await run('handoff.cards[0].field.value'),'Проверка звука')
    console.log('Harbor: call, mute, progress, approval, fold, hang up, pagehide and loss of connection passed')
  }finally{
    await run('harborCall.stop();delete navigator.wakeLock;window.RTCPeerConnection=window.savedPeer;navigator.mediaDevices.getUserMedia=window.savedMedia')
    bridge.call=original
  }
}

module.exports.simulate=async run=>{
  await run('window.savedPeer=window.RTCPeerConnection;window.savedMedia=navigator.mediaDevices.getUserMedia')
  await run('('+function(){
    window.awake=0
    Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{async request(kind){
      if(kind!=='screen')throw Error('wrong lock')
      window.awake++
      return {async release(){window.awake--}}
    }}})
    navigator.mediaDevices.getUserMedia=async()=>{
      const track=window.testTrack={enabled:true,stop(){this.stopped=true}}
      return {getTracks:()=>[track],getAudioTracks:()=>[track]}
    }
    window.RTCPeerConnection=class{
      constructor(){window.testPeer=this}
      createDataChannel(){return this.channel={readyState:'connecting'}}
      addTrack(){}
      async createOffer(){return {sdp:'v=0\r\nm=audio 9\r\nm=application 9'}}
      async setLocalDescription(v){this.localDescription=v}
      async setRemoteDescription(v){
        this.remoteDescription=v
        this.connectionState='connected'
        this.channel.readyState='open'
        this.channel.onopen()
      }
      getStats(){return new Map()}
      close(){this.closed=true}
    }
  }.toString()+')()')
}
