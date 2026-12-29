'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')
const {Bridge}=require('../connections')
const {create,bot}=require('./fixture')
const {measure}=require('./bench')

function setup(){
  const desk=create(),host=desk.hosts.get('m0'),bridge=host.bridge
  host.spec.durable=true
  const call=bridge.call.bind(bridge)
  bridge.call=async(method,p)=>{
    if(method==='handoff/attach'){
      bridge.calls.push({method,p})
      return {protocol:1,active:bridge.active}
    }
    return call(method,p)
  }
  const watch=(rev,compact=true)=>desk.perform({host:'m0',threadId:'a',action:'watch',rev,compact})
  return {desk,host,bridge,watch}
}
test('compact watch is opt-in and a missed reply, new viewer or stale version gets the whole feed',async()=>{
  const {watch,bridge}=setup()
  const first=await watch()
  const append=delta=>bridge.notify('item/agentMessage/delta',{turnId:'fresh',itemId:'bot',delta})
  append('первый')
  const second=await watch(first.rev)
  assert.equal(second.base,first.rev)
  assert.equal(second.keep,2)
  assert.equal(second.messages[0].text,'первый')
  append(' второй')
  const third=await watch(second.rev)
  assert.equal(third.keep,3)
  assert.equal(third.append,' второй')
  assert.deepEqual(third.messages,[])
  for(const full of [await watch(second.rev),await watch(first.rev),await watch(),await watch(first.rev,false)]){
    assert.equal(full.base,undefined)
    assert.equal(full.messages.at(-1).text,'первый второй')
    assert.equal(full.messages.length,3)
  }
  bridge.notify('item/completed',{turnId:'fresh',item:{...bot('bot','Исправлено'),phase:'final_answer'}})
  const corrected=await watch(third.rev)
  assert.equal(corrected.keep,2)
  assert.equal(corrected.append,'')
  assert.equal(corrected.messages[0].phase,'final_answer')
  assert.equal(corrected.messages[0].text,'Исправлено')
})
test('active history and its next live fragment stay in order after reconnect, including empty item start',async()=>{
  const {watch,bridge}=setup()
  await watch()
  bridge.disconnect()
  bridge.active='t'
  bridge.turns=[{id:'t',status:'inProgress',items:[{...bot('m','Начало '),phase:'commentary'},{id:'z',type:'webSearch'}]}]
  const first=await watch()
  assert.equal(first.turnId,'t')
  bridge.notify('item/started',{turnId:'t',item:bot('m','')})
  bridge.notify('item/agentMessage/delta',{turnId:'t',itemId:'m',delta:'и конец'})
  const result=await watch(first.rev,false)
  assert.deepEqual(result.messages.map(x=>x.key),['t/m','t/z'])
  assert.equal(result.messages[0].phase,'commentary')
  assert.equal(result.messages[0].text,'Начало и конец')
  bridge.notify('item/completed',{turnId:'t',item:bot('m','Готовый ответ')})
  assert.equal((await watch()).messages[0].text,'Готовый ответ')
  assert.ok(!bridge.calls.some(c=>c.method==='turn/start'))
})
test('only the verified active turn clears the disconnect warning and closing a thread retires its prompts',async()=>{
  const {watch,bridge}=setup()
  bridge.active='t'
  assert.equal((await watch()).turnId,'t')
  bridge.disconnect()
  const resumed=await watch()
  assert.equal(resumed.turnId,'t')
  assert.equal(resumed.warning,'')
  bridge.notify('item/commandExecution/requestApproval',{turnId:'t',command:'git status'},7)
  assert.equal((await watch()).pending.length,1)
  bridge.active=null
  bridge.notify('thread/closed',{})
  const closed=await watch()
  assert.equal(closed.pending.length,0)
  assert.equal(closed.turnId,null)
  assert.equal(bridge.writes.length,0)
  assert.ok(!bridge.calls.some(c=>c.method==='turn/start'))
})
test('idle handset subscriptions are released before eviction and a returning viewer can attach again',async()=>{
  const {desk,host,watch,bridge}=setup()
  await watch()
  const chat=host.chats.get('a')
  chat.touched=0
  desk.sweep()
  await watch()
  assert.equal(bridge.calls.filter(c=>c.method==='thread/unsubscribe').length,1)
  assert.equal(bridge.calls.filter(c=>c.method==='handoff/attach').length,2)
  assert.equal(chat.subscribed,bridge.generation)
  chat.touched=0
  bridge.notify('turn/started',{turn:{id:'t'}})
  desk.sweep()
  assert.ok(host.chats.has('a'))
  assert.equal(bridge.calls.filter(c=>c.method==='thread/unsubscribe').length,1)
})
test('a stream error rejects pending calls once without an unhandled readline error',async()=>{
  const proc=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:1})
  const b=new Bridge({start:()=>proc})
  let events=0
  b.on('disconnect',()=>events++)
  const ready=b.open()
  proc.stdout.emit('error',Error('lost pipe'))
  await assert.rejects(ready,/Соединение/)
  assert.equal(events,1)
  assert.equal(b.pending.size,0)
})
test('three chats reconstruct the entire feed while reducing response bytes',async()=>{
  const result=await measure(120,40)
  assert.ok(result.compact<result.full/10)
})

test('three busy chats survive 54 disconnects with viewers at different revisions',async()=>{
  const {Chat}=require('../desk')
  const copy=x=>JSON.parse(JSON.stringify(x))
  const simulate=async host=>{
    const bridge={connected:true,generation:1}
    const chat=new Chat({spec:{durable:true},bridge},{id:'same',cwd:'X:/projects/'+host,title:host})
    const viewers=[{},{}]
    let frames=0,drops=0
    async function read(client){
      const full=chat.state()
      const packet=copy(await chat.wait(client.rev,null,true))
      if(packet.base!==undefined){
        assert.equal(packet.base,client.rev)
        const prefix=client.messages.slice(0,packet.keep)
        if(packet.append){
          const last=prefix.pop()
          prefix.push({...last,text:last.text+packet.append})
        }
        client.messages=prefix.concat(packet.messages)
      }else client.messages=packet.messages
      client.rev=packet.rev
      assert.equal(packet.meta.title,host)
      assert.deepEqual(client.messages,copy(full.messages))
      assert.equal(new Set(client.messages.map(m=>m.key)).size,client.messages.length)
      frames++
    }
    const update=(method,p)=>chat.onMessage({method,params:{threadId:'same',...p}})
    for(let i=0;i<1200;i++){
      const j=i%10,turnId='t'+Math.floor(i/10)
      if(!j){
        chat.begin(turnId)
        update('item/started',{turnId,item:{type:'userMessage',id:'u',content:[{type:'text',text:host+' '+turnId}]}})
      }
      update('item/agentMessage/delta',{turnId,itemId:'i',delta:j+' '})
      if(i%67===5){
        bridge.connected=false
        chat.disconnect()
        await read(viewers[0])
        chat.stored=chat.state().messages
        chat.stream=[]
        bridge.connected=true
        bridge.generation++
        chat.begin(turnId)
        drops++
      }
      const expected=Array.from({length:j+1},(_,x)=>x+' ').join('')
      assert.equal(chat.state().messages.find(m=>m.key===turnId+'/i').text,expected)
      if(j===9)update('turn/completed',{turn:{id:turnId,status:'completed',items:[bot('i',host+' final '+i)]}})
      if(i%11!==1)await read(viewers[0])
      if(i%4===0)await read(viewers[1])
    }
    clearTimeout(chat.releaseTimer)
    assert.equal(chat.waiters.listenerCount('change'),0)
    assert.equal(chat.turnId,null)
    return {frames,drops}
  }
  const stats=await Promise.all(['A','B','C'].map(simulate))
  assert.equal(stats.reduce((n,x)=>n+x.frames,0),4227)
  assert.equal(stats.reduce((n,x)=>n+x.drops,0),54)
})
