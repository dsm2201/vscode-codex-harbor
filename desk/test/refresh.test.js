'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {create,bot}=require('./fixture')
function rig(){
  const desk=create(),host=desk.hosts.get('m0'),b=host.bridge
  const p={host:'m0',threadId:'a',cwd:b.thread.cwd}
  const run=(action='watch',args={})=>desk.perform({...p,action,...args})
  return {desk,host,b,run}
}
test('manual refresh and periodic full read reconcile changes with an identical head, no side effects',async()=>{
  const {host,b,run}=rig()
  await run()
  b.turns[0].items[1].text='fixed'
  assert.equal((await run('watch',{force:true})).messages.at(-1).text,'fixed')
  b.turns[0].items[1].text='newer'
  const chat=host.chats.get('a')
  chat.pageRead=chat.lastRead=0
  await chat.refresh()
  assert.equal(chat.state().messages.at(-1).text,'newer')
  assert.ok(b.calls.every(c=>['thread/read','thread/turns/list','thread/queue/list'].includes(c.method)))
})
test('a late read cannot overwrite a streaming fragment and a missed completion is reconciled without resending',async()=>{
  const {b,run,host}=rig()
  const call=b.call.bind(b)
  host.spec.durable=true
  let active='turn'
  b.call=(m,p)=>m==='handoff/attach'?Promise.resolve({protocol:1,active,finished:active?null:'turn'}):call(m,p)
  await run()
  const chat=host.chats.get('a')
  const refresh=chat.refresh(true,true)
  b.notify('item/agentMessage/delta',{turnId:'turn',itemId:'bot',delta:'in flight'})
  await refresh
  assert.equal(chat.state().messages.at(-1).text,'in flight')
  active=null
  b.turns=[{id:'turn',status:'completed',items:[bot('bot','complete')]}]
  const fresh=await run('watch',{force:true})
  assert.equal(fresh.turnId,null)
  assert.equal(fresh.messages.at(-1).text,'complete')
  assert.ok(!b.calls.some(x=>x.method==='turn/start'||x.method==='thread/resume'))
})
test('column context, account limits and per-chat model choices are constrained to the connected host',async()=>{
  const {b,run}=rig()
  const call=b.call.bind(b)
  b.call=async(m,p)=>{
    if(m==='account/read')return {account:{type:'chatgpt',email:'private@example.invalid',planType:'plus'}}
    if(m==='model/list')return {data:[{model:'one',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}
    if(m==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:72,windowDurationMins:300,resetsAt:123}}}
    return call(m,p)
  }
  await run()
  b.notify('thread/tokenUsage/updated',{tokenUsage:{last:{totalTokens:420},modelContextWindow:1000}})
  const info=await run('column')
  assert.equal(info.contextPercent,42)
  assert.equal(info.windows[0].remaining,28)
  assert.equal(info.windows[0].reset,123000)
  assert.ok(!JSON.stringify(info).includes('private'))
  await assert.rejects(run('send',{text:'input',nonce:randomUUID(),choice:{model:'one',effort:'evil'}}))
  const nonce=randomUUID(),choice={model:'one',effort:'high'}
  await run('send',{text:'input',nonce,choice})
  await run('send',{text:'input',nonce,choice})
  const sends=b.calls.filter(c=>c.method==='turn/start')
  assert.equal(sends.length,1)
  assert.equal(sends[0].p.model,'one')
  assert.equal(sends[0].p.effort,'high')
})

test('inactive phone frees empty proxies only, with immediate reconnect and no duplicate send',async()=>{
  const {desk,host,b,run}=rig()
  host.spec.durable=true
  await run('list')
  host.touched=Date.now()-620000
  b.pending=new Map([['busy',{}]])
  desk.sweep()
  assert.ok(b.connected)
  b.pending.clear()
  desk.sweep()
  assert.equal(b.connected,false)
  assert.equal(b.retryAt,0)
  await run('list')
  assert.ok(b.connected)
  const chat=await host.chat('a')
  chat.touched=host.touched=Date.now()-620000
  chat.turnId='working'
  desk.sweep()
  assert.ok(b.connected)
  assert.ok(!b.calls.some(x=>x.method==='turn/start'))
})

test('mobile owner shares profile reads only with attached columns and invalidates on account changes',async()=>{
  const {Owner}=require('../../lib/deskHost')
  const owner=new Owner(()=>{})
  const id=randomUUID(),s={mobile:true,chats:new Set([id])}
  const calls=[]
  owner.call=async(method,params)=>{
    calls.push(method)
    if(method==='thread/read')return {thread:{id:params.threadId,cwd:'work',model:'one'}}
    if(method==='account/read')return {account:{type:'chatgpt',email:'private@example.invalid',planType:'plus'}}
    if(method==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:72,windowDurationMins:300,resetsAt:123}}}
    if(method==='model/list')return {data:[{model:'one',supportedReasoningEfforts:[{reasoningEffort:'high'}]}]}
    throw Error('unexpected')
  }
  await assert.rejects(owner.columnInfo(s,'other'))
  await assert.rejects(owner.columnInfo({...s,mobile:false},id))
  assert.equal(calls.length,0)
  const [a,b]=await Promise.all([owner.columnInfo(s,id),owner.columnInfo(s,id)])
  assert.deepEqual(a,b)
  assert.equal(calls.filter(m=>m==='account/read').length,1)
  assert.equal(a.profile.windows[0].remaining,28)
  assert.doesNotMatch(JSON.stringify(a),/private|email|cwd|path/i)
  const late=owner.columnInfo(s,id)
  owner.fromCodex({method:'account/updated',params:{}})
  await assert.rejects(late)
  await owner.columnInfo(s,id)
  assert.equal(calls.filter(m=>m==='account/read').length,2)
})
