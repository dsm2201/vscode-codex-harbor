'use strict'
// Use the real Windows app-server in an empty CODEX_HOME, on a loopback-only
// test provider. No API credentials, SSH connections or real chat IDs.
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const http=require('node:http')
const {spawn}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const assert=require('node:assert/strict')
const {cliPath}=require('../../lib/transport')
const {Desk}=require('../desk')
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const root=fs.mkdtempSync(path.join(os.tmpdir(),'handoff-desk-test-'))
const cwd=path.join(root,'work'),profile=path.join(root,'profile')
fs.mkdirSync(cwd)
fs.mkdirSync(profile)
let count=0
let unblock
const gate=new Promise(resolve=>{unblock=resolve})
const mock=http.createServer(async(req,res)=>{
  const raw=[]
  for await(const chunk of req)raw.push(chunk)
  if(req.method!=='POST'||!req.url.startsWith('/v1/responses')){res.writeHead(404);res.end();return}
  const index=++count
  const id='resp_'+index
  const response={id,object:'response',created_at:Math.floor(Date.now()/1000),status:'in_progress',model:'gpt-5.4',output:[]}
  const item={id:'msg_'+index,type:'message',role:'assistant',content:[],status:'in_progress'}
  res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
  let i=0
  const event=(type,v)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:i++,...v})+'\n\n')
  event('response.created',{response})
  event('response.output_item.added',{output_index:0,item})
  if(index===3)await gate
  const base={output_index:0,item_id:item.id,content_index:0}
  const part={type:'output_text',text:'',annotations:[]}
  event('response.content_part.added',{...base,part})
  for(const delta of ['Desk fixture ',String(index)]){
    event('response.output_text.delta',{...base,delta})
    part.text+=delta
    await wait(150)
  }
  event('response.output_text.done',{...base,text:part.text})
  event('response.content_part.done',{...base,part})
  item.content.push(part)
  item.status='completed'
  event('response.output_item.done',{output_index:0,item})
  event('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:3,output_tokens:3,total_tokens:6}}})
  res.end()
})
const start=()=>{
  const base='http://127.0.0.1:'+mock.address().port+'/v1'
  const config=['model_provider="deskfixture"','model="gpt-5.4"','model_providers.deskfixture.name="Desk Fixture"',
    'model_providers.deskfixture.base_url="'+base+'"','model_providers.deskfixture.wire_api="responses"',
    'model_providers.deskfixture.requires_openai_auth=false','analytics.enabled=false','check_for_update_on_startup=false']
  const env={CODEX_HOME:profile,HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root}
  for(const k of ['SystemRoot','PATH','PATHEXT','ComSpec','WINDIR','ProgramFiles','ProgramData','USERNAME','COMPUTERNAME'])env[k]=process.env[k]
  return spawn(cliPath(),[...config.flatMap(s=>['-c',s]),'app-server'],{env,cwd,windowsHide:true,stdio:'pipe'})
}
const desk=new Desk([{id:'fixture',name:'test',local:true,start}])
const host=desk.hosts.get('fixture')
async function main(){
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve))
  host.known.set('project',{id:'project',cwd})
  const perform=(action,data={})=>desk.perform({host:'fixture',action,cwd,nonce:randomUUID(),...data})
  const meta=await perform('create',{base:'project'})
  const threadId=meta.id
  const chat=host.chats.get(threadId)
  assert.equal(meta.cwd,cwd)
  async function turn(index){
    const res=await perform('send',{threadId,text:'Please respond with the fixture marker '+index})
    assert.equal(res.accepted,true)
    for(let i=0;i<130&&chat.turnId;i++)await wait(100)
    assert.equal(chat.turnId,null)
    assert.equal(chat.warning,'')
    assert.ok(chat.state().messages.some(m=>m.text==='Desk fixture '+index))
    console.log('Turn',index,'received, stream OK')
    await chat.release()
    await wait(850)
    const snapshot=await perform('watch',{threadId})
    assert.ok(snapshot.messages.some(m=>m.text==='Desk fixture '+index))
    console.log('Turn',index,'recovered from history')
  }
  await turn(1)
  await turn(2)
  assert.ok((await perform('list')).data.some(t=>t.id===threadId))
  console.log('Catalog, creation, streaming, release and resume passed')
  // A second independent app-server must be able to observe and queue while
  // the first owns the thread. It must not be able to start a competing turn.
  const second=new Desk([{id:'observer',name:'test2',local:true,start}])
  const observer=second.hosts.get('observer')
  const other=(action,args={})=>second.perform({host:'observer',action,cwd,threadId,nonce:randomUUID(),...args})
  try{
    await observer.bridge.open()
    await perform('send',{threadId,text:'Wait for the other client'})
    for(let i=0;i<100&&count<3;i++)await wait(100)
    assert.equal(count,3)
    await wait(500)
    assert.equal((await other('watch')).owned,false)
    await assert.rejects(other('send',{text:'Should be blocked'}))
    await other('queue',{text:'Temporary message'})
    const queued=(await other('queueItems')).items[0]
    assert.equal(queued.text,'Temporary message')
    assert.equal((await other('cancelQueued',{jobId:queued.id})).deleted,true)
    await other('queue',{text:'Process when free'})
    unblock()
    for(let i=0;i<150&&count<4;i++)await wait(100)
    assert.equal(count,4)
    for(let i=0;i<100&&chat.turnId;i++)await wait(100)
    assert.equal((await other('queueItems')).items.length,0)
    assert.equal(chat.turnId,null)
    console.log('Independent writer lock, observing, cancellation and queue delivery passed')
  }finally{unblock();observer.bridge.disconnect()}
}
main().catch(e=>{console.error(e.message,e.stack.split('\n').slice(1,4).join('\n'),{count});process.exitCode=1}).finally(()=>{
  host.bridge.disconnect()
  mock.close()
  mock.closeAllConnections()
})
