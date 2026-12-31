'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const fs=require('node:fs'),vm=require('node:vm')
const {create,bot,user}=require('./fixture')

test('only a successful live turn publishes its final message, even if the next turn already started',async()=>{
  const desk=create(),host=desk.hosts.get('m0'),b=host.bridge
  const run=(action,more)=>desk.perform({host:'m0',threadId:'a',cwd:b.thread.cwd,action,nonce:randomUUID(),text:'test',...more})
  const initial=await run('watch',{compact:true})
  assert.equal(initial.lastReply,null)
  const {turnId}=await run('send')
  assert.equal(turnId,'newturn')
  assert.equal((await run('steer',{expectedTurnId:turnId})).turnId,turnId)
  const chat=host.chats.get('a')
  for(const phase of ['commentary','partial_answer','final_answer']){
    b.notify('item/completed',{turnId,item:{...bot(phase,phase),phase}})
    assert.equal(chat.state().lastReply,null)
  }
  b.notify('turn/completed',{turn:{id:turnId,status:'completed',items:[]}})
  chat.begin('next')
  const reply={turnId,key:turnId+'/final_answer'}
  assert.deepEqual((await run('watch',{rev:initial.rev,compact:true})).lastReply,reply)
  for(const [id,status,item] of [
    ['next','interrupted',bot('end','stopped')],['failed','failed',bot('end','failed')],
    ['plan','completed',{type:'plan',text:'not an answer'}],
    ['comment','completed',{...bot('c','progress'),phase:'commentary'}],
    ['partial','completed',{...bot('p','draft'),phase:'partial_answer'}],
    ['async','completed',{...bot('p','question'),delivery:'async'}]
  ]){
    chat.begin(id)
    b.notify('turn/completed',{turn:{id,status,items:[item]}})
    assert.deepEqual(chat.state().lastReply,reply)
  }
  chat.begin('old')
  b.notify('turn/completed',{turn:{id:'old',status:'completed',items:[bot('end','legacy answer')]}})
  b.notify('turn/completed',{turn:{id:turnId,status:'completed',items:[bot('end','duplicate')]}})
  assert.deepEqual(chat.state().lastReply,{turnId:'old',key:'old/end'})
  assert.equal(b.calls.filter(c=>c.method==='turn/start').length,1)
})

const source=fs.readFileSync(require.resolve('../public/speech.js'),'utf8')
function handset(initial='always'){
  const document={hidden:false,querySelector:()=>null},spoken=[],tips=[],saved=[]
  const local={localService:true,lang:'ru-RU'}
  const synth={getVoices:()=>[local],speak:u=>spoken.push(u),cancel:()=>{}}
  const window={speechSynthesis:synth,SpeechSynthesisUtterance:class{constructor(t){this.text=t}}}
  vm.runInNewContext(source,{window,document,confirm:()=>false,SpeechSynthesisUtterance:window.SpeechSynthesisUtterance,
    setTimeout:fn=>synth.timer=fn,clearTimeout:handle=>{if(handle===synth.timer)synth.timer=null}})
  const state={active:true,recording:false}
  const speech=window.harborSpeech.create({initial,save:x=>saved.push(x),notify:x=>tips.push(x),
    update(){},recording:()=>state.recording})
  const button={isConnected:true,setAttribute(){},removeAttribute(){}}
  const slot={epoch:1,connected:true,nodes:new Map(),c:{node:{classList:{contains:()=>state.active}}},
    state:{lastReply:null,messages:[]}}
  const tracker=speech.track()
  function answer(id,text,receipts=[]){
    const previous=slot.state,key=id+'/answer'
    slot.state={lastReply:{turnId:id,key,receipts}}
    slot.nodes.set(key,{text,role:'assistant',phase:'final_answer',node:{querySelector:()=>button}})
    return tracker.changed(slot,previous)
  }
  return {document,synth,local,state,slot,button,spoken,tips,saved,speech,tracker,answer}
}

test('mode defaults to off, history, inactive cards, hidden pages, recording and replay remain silent',async()=>{
  const h=handset('unknown')
  assert.equal(h.speech.mode,'off')
  await h.answer('1','old')
  h.speech.configure('always')
  await h.tracker.changed(h.slot,null)
  h.state.active=false
  await h.answer('2','other')
  h.state.active=true;h.document.hidden=true
  await h.answer('3','hidden')
  h.document.hidden=false;h.state.recording=true
  await h.answer('4','recording')
  h.state.recording=false
  await h.answer('4','same')
  await h.answer('5','final')
  await h.answer('5','reconnected')
  h.speech.configure('off')
  assert.deepEqual(h.spoken.map(u=>u.text),['final'])
  assert.equal(h.speech.playing,false)
  assert.deepEqual(h.saved,['always','off'])
})

test('a late send acknowledgement must match the dictated turn, never a typed or failed submission',async()=>{
  const h=handset('dictation')
  let accept
  h.tracker.sent(new Promise(resolve=>{accept=resolve}),randomUUID())
  const reading=h.answer('t','spoken')
  assert.equal(h.spoken.length,0)
  accept({turnId:'t'})
  await reading
  await h.answer('typed','silent')
  h.tracker.sent(Promise.resolve(false),randomUUID())
  await h.answer('failed','silent')
  h.tracker.sent(Promise.resolve({turnId:'new'}),randomUUID())
  const switched=h.answer('new','stale')
  h.speech.stop()
  await switched
  assert.deepEqual(h.spoken.map(u=>u.text),['spoken'])
})

test('queued dictation only matches the originating handset after the prompt leaves the feed',async()=>{
  const h=handset('dictation'),id=randomUUID(),desk=create(),host=desk.hosts.get('m0'),b=host.bridge
  const chat=await host.chat('a')
  const request=desk.perform({host:'m0',threadId:'a',cwd:b.thread.cwd,action:'queue',nonce:id,text:'same'})
  h.tracker.sent(request,id)
  await request
  await h.answer('earlier','no',[randomUUID()])
  chat.begin('later')
  for(const clientId of [id,'private data']){
    b.notify('item/completed',{turnId:'later',item:{...user('u','same'),clientId}})
  }
  for(let i=0;i<250;i++)chat.put({type:'webSearch',id:'s'+i},'later')
  b.notify('turn/completed',{turn:{id:'later',status:'completed',items:[bot('answer','yes')]}})
  assert.ok(chat.state().messages.every(m=>m.role!=='user'))
  const {receipts}=chat.state().lastReply
  assert.deepEqual(receipts,[id])
  await h.answer('later','yes',receipts)
  await h.answer('next','no',receipts)
  assert.deepEqual(h.spoken.map(u=>u.text),['yes'])
})

test('code, links and unfinished blocks stay silent, long words survive and cancelled callbacks cannot restart',async()=>{
  const h=handset(),word='а'.repeat(456)
  const text=['**Ответ**','~~~sh','code','~~~','> \x60\x60\x60','> code','> \x60\x60\x60','    code',
    '[подробности](https://localhost/test)',word,'\x60\x60\x60js','secret'].join('\n')
  await h.answer('x',text)
  for(let i=0;i<h.spoken.length;i++)h.spoken[i].onend()
  assert.equal(h.spoken.map(u=>u.text).join('').replace(/ /g,''),'Ответподробности'+word)
  assert.ok(h.spoken.every(u=>u.text.length<=190&&u.voice===h.local))
  const count=h.spoken.length
  h.speech.play(h.button,word,true)
  const old=h.spoken.at(-1)
  h.speech.stop()
  h.speech.play(h.button,word,true)
  old.onend();old.onerror()
  assert.equal(h.spoken.length,count+2)
  assert.equal(h.speech.playing,true)
  h.spoken.at(-1).onerror()
  assert.equal(h.speech.playing,false)
  assert.equal(h.tips.length,1)
})

test('no automatic network voice without consent, no persisted grant or retry after a browser error',async()=>{
  const h=handset()
  h.synth.getVoices=()=>[{lang:'ru-RU',localService:false}]
  await h.answer('first','private')
  h.speech.play(h.button,'private',true)
  assert.equal(h.spoken.length,0)
  h.speech.network=true
  await h.answer('second','permitted')
  assert.equal(h.spoken.length,1)
  h.spoken[0].onerror()
  await h.answer('second','duplicate')
  assert.equal(h.spoken.length,1)
  assert.deepEqual(h.saved,[])
  h.speech.configure('off')
  assert.equal(h.speech.network,false)
})

test('a silent autoplay rejection releases the stop button without replaying, long speech waits for end',async()=>{
  const h=handset()
  await h.answer('blocked','blocked')
  h.synth.timer()
  assert.equal(h.speech.playing,false)
  assert.equal(h.spoken.length,1)
  assert.equal(h.tips.length,1)
  await h.answer('long','long')
  h.spoken[1].onstart()
  assert.equal(h.synth.timer,null)
  assert.equal(h.speech.playing,true)
  h.spoken[1].onend()
  assert.equal(h.speech.playing,false)
})
