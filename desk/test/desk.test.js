'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const {mkdtempSync,writeFileSync}=require('node:fs')
const {tmpdir}=require('node:os')
const path=require('node:path')
const {create,user,bot}=require('./fixture')
const {serverFor,random}=require('../server')
const {messages,question,decision}=require('../protocol')

function rig(){
  const d=create()
  const h=d.hosts.get('m0'),b=h.bridge
  const p={host:'m0',threadId:'a',cwd:b.thread.cwd}
  const run=(action,args={})=>d.perform({...p,action,text:'new',nonce:randomUUID(),...args})
  return {d,h,b,p,run}
}
test('viewing a conversation never resumes or sends and wait aborts cleanly',async()=>{
  const {h,b,run}=rig()
  const v=await run('watch')
  assert.equal(v.owned,false)
  assert.deepEqual(v.messages.map(m=>m.text),['hello','world'])
  const controller=new AbortController()
  const t=h.chats.get('a')
  const waiting=t.wait(v.rev,controller.signal)
  controller.abort()
  assert.equal((await waiting).same,true)
  assert.equal(t.waiters.listenerCount('change'),0)
  assert.deepEqual(b.calls.map(c=>c.method),['thread/read','thread/turns/list','thread/queue/list'])
})
test('an unchanged thread only reads the newest turn header',async()=>{
  const {h,b,run}=rig()
  await run('watch')
  const t=h.chats.get('a')
  t.lastRead=0
  await t.refresh()
  assert.equal(b.calls.at(-1).p.itemsView,'notLoaded')
  assert.equal(b.calls.at(-1).p.limit,1)
  b.turns.unshift({id:'updated',status:'completed',items:[bot('3','newer')]})
  t.lastRead=0
  await t.refresh()
  assert.equal(t.state().messages.at(-1).text,'newer')
})
test('identical thread IDs on different hosts stay separate, including rapid retries',async()=>{
  const {d,b,run}=rig(),nonce=randomUUID()
  await run('watch')
  await run('watch',{host:'m1'})
  await Promise.all([run('send',{nonce}),run('send',{nonce})])
  await assert.rejects(run('send',{nonce,host:'m1'}))
  assert.equal(b.calls.filter(c=>c.method==='turn/start').length,1)
  assert.equal(b.calls.find(c=>c.method==='thread/resume').p.sandbox,'workspace-write')
  assert.equal(b.calls.find(c=>c.method==='turn/start').p.approvalPolicy,'on-request')
  const other=d.hosts.get('m1')
  assert.equal(other.chats.get('a').turnId,null)
  assert.equal(other.bridge.calls.filter(c=>c.method==='turn/start').length,0)
})
test('only allow continuation in the verified project on an idle thread',async()=>{
  const {b,run,h}=rig()
  await assert.rejects(run('send'))
  await run('watch')
  await assert.rejects(run('send',{cwd:'wrong'}))
  for(const override of [{id:'wrong'},{cwd:'wrong'},{status:{type:'active'}},{canAcceptDirectInput:false}]){
    b.resumed={...b.thread,...override}
    await assert.rejects(run('send'))
    assert.equal(h.chats.get('a').owned,false)
  }
  assert.equal(b.calls.filter(c=>c.method==='turn/start').length,0)
})
test('steer, partial reply, final reply, interrupt and stale action checks',async()=>{
  const {b,h,run}=rig()
  await run('watch')
  await run('send')
  const chat=h.chats.get('a')
  const delta={turnId:'newturn',itemId:'bot'}
  b.notify('item/started',{turnId:'newturn',item:user('user','new')})
  b.notify('item/agentMessage/delta',{...delta,delta:'a'})
  b.notify('item/agentMessage/delta',{...delta,delta:'b'})
  assert.equal(chat.state().messages.at(-1).text,'ab')
  await assert.rejects(run('steer',{expectedTurnId:'wrong'}))
  await assert.rejects(run('interrupt',{expectedTurnId:'wrong'}))
  await run('steer',{expectedTurnId:'newturn'})
  await run('interrupt',{expectedTurnId:'newturn'})
  b.notify('turn/completed',{turn:{id:'newturn',status:'completed',items:[bot('bot','abc')]}})
  b.notify('item/agentMessage/delta',{...delta,delta:'late'})
  assert.equal(chat.state().messages.at(-1).text,'abc')
  assert.equal(chat.state().turnId,null)
  await assert.rejects(run('steer',{expectedTurnId:'newturn'}))
})
test('a disconnect after sending never retries the same operation',async()=>{
  const {b,run,h}=rig()
  await run('watch')
  b.fail=true
  const nonce=randomUUID()
  await assert.rejects(run('send',{nonce}))
  assert.ok(h.chats.get('a').warning)
  await run('watch')
  await assert.rejects(run('send',{nonce}))
  assert.equal(b.calls.filter(c=>c.method==='turn/start').length,1)
})
test('a manual queue operation only enqueues, even for an observed chat',async()=>{
  const {b,run}=rig()
  b.turns[0].status='interrupted'
  assert.equal((await run('watch')).observed,true)
  await run('queue')
  assert.equal(b.queue.length,1)
  assert.deepEqual((await run('queueItems')).items,[{id:'job',text:'new'}])
  await assert.rejects(run('cancelQueued',{jobId:'other'}))
  assert.equal((await run('cancelQueued',{jobId:'job'})).deleted,true)
  assert.equal(b.queue.length,0)
  assert.equal(b.calls.some(c=>['thread/resume','turn/start','turn/steer'].includes(c.method)),false)
})
test('new chats require a known project and use no client-supplied shell or model',async()=>{
  const {b,run}=rig()
  await assert.rejects(run('create',{base:'a'}))
  await run('list')
  await assert.rejects(run('create',{base:'a',cwd:'C:\\wrong'}))
  await run('create',{base:'a',sandbox:'danger-full-access',model:'other'})
  assert.deepEqual(b.calls.at(-1).p,{cwd:b.thread.cwd,sandbox:'workspace-write',approvalPolicy:'on-request'})
})
test('a prompt is scoped to one thread and generation, with no silent approval',async()=>{
  const {h,b,run}=rig()
  await run('watch')
  await run('send')
  const chat=h.chats.get('a')
  const request={turnId:'newturn',command:'git status',cwd:b.thread.cwd}
  b.notify('item/commandExecution/requestApproval',request,54)
  const {token}=chat.state().pending[0]
  assert.equal((await run('activity')).tasks[0].pending,1)
  assert.equal(b.writes.length,0)
  await assert.rejects(run('reply',{token:'bad',accept:true}))
  await run('reply',{token,accept:false})
  assert.deepEqual(b.writes,[{id:54,result:{decision:'decline'}}])
  await assert.rejects(run('reply',{token,accept:true}))
  b.notify('item/tool/requestUserInput',{turnId:'newturn',questions:[{id:'pick',question:'Test?'}]},55)
  const q=chat.state().pending[0]
  await assert.rejects(run('reply',{token:q.token,answers:{}}))
  await run('reply',{token:q.token,answers:{pick:'yes'}})
  assert.deepEqual(b.writes.at(-1).result.answers.pick,{answers:['yes']})
  b.notify('item/commandExecution/requestApproval',request,56)
  const stale=chat.state().pending[0].token
  b.disconnect()
  await run('watch')
  await assert.rejects(run('reply',{token:stale,accept:true}))
  assert.equal(b.writes.length,2)
})
test('raw tool output, internal notes and unexpected permissions are excluded',()=>{
  const visible=messages({id:'test',items:[{type:'reasoning',text:'private'},
    {type:'commandExecution',command:'private',aggregatedOutput:'private'},{type:'fileChange',changes:[{path:'safe',diff:'private'}]},
    {type:'userMessage',content:[{type:'image',url:'private'}]}]},true)
  assert.equal(JSON.stringify(visible).includes('private'),false)
  const q=question({id:1,method:'item/commandExecution/requestApproval',params:{command:'test',availableDecisions:['decline']}})
  assert.throws(()=>decision(q,{accept:true}))
})
test('HTTP session requires a fresh, single-use grant and exact browser origin',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'desk-grant-test-'))
  const d=create()
  const server=serverFor(d,dir)
  let site
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  site='http://127.0.0.1:'+server.address().port
  t.after(()=>server.close())
  const call=(action,args={},session='',origin=site)=>fetch(site+'/api',{method:'POST',
    headers:{origin,'Content-Type':'application/json','X-Handoff-Desk':'1','X-Desk-Session':session},body:JSON.stringify({action,...args})})
  const grant=random()
  writeFileSync(path.join(dir,'grant-'+grant),server.instance)
  assert.equal((await call('bootstrap')).status,403)
  assert.equal((await call('unlock',{grant},'','https://invalid.example')).status,403)
  const {session}=await (await call('unlock',{grant})).json()
  assert.ok(session)
  assert.equal((await call('unlock',{grant})).status,403)
  assert.equal((await call('bootstrap',{},session,'https://invalid.example')).status,403)
  assert.equal((await call('bootstrap',{},session)).status,200)
  assert.equal((await fetch(site+'/server.js')).status,404)
  const h=d.hosts.get('m0')
  await d.perform({action:'watch',host:'m0',threadId:'a'})
  h.chats.get('a').turnId='running'
  assert.equal((await call('close',{},session)).status,409)
  h.chats.get('a').turnId=null
  assert.equal((await call('close',{},session)).status,200)
})
