'use strict'
// Loopback-free. Count actual JSON bytes and verify every reconstructed
// message on the full and compact watch protocols using identical fixtures.
const {Chat}=require('../desk')
const assert=require('node:assert/strict')
const size=x=>Buffer.byteLength(JSON.stringify(x))
async function measure(length=120,updates=40){
  let full=0,compact=0
  for(const id of ['one','two','three']){
    const chat=new Chat({spec:{durable:true},bridge:{connected:true}},{id,title:'Проект '+id,cwd:'D:\\test\\'+id})
    chat.stored=Array.from({length},(_,i)=>({key:'p/'+i,role:i%2?'user':'assistant',text:i+' '+('Пример сообщения. '.repeat(15))}))
    chat.begin('t')
    let rev,rendered=[]
    for(let i=0;i<=updates;i++){
      if(i)chat.onMessage({method:'item/agentMessage/delta',params:{threadId:id,turnId:'t',itemId:'reply',delta:'Фрагмент '+i+' '}})
      const normal=await chat.wait(rev)
      const patch=await chat.wait(rev,null,true)
      full+=size(normal)
      compact+=size(patch)
      if(patch.base){
        assert.equal(patch.base,rev)
        rendered=rendered.slice(0,patch.keep)
        if(patch.append){
          const last=rendered.pop()
          rendered.push({...last,text:last.text+patch.append})
        }
        rendered.push(...patch.messages)
      }else rendered=patch.messages
      assert.deepEqual(rendered,normal.messages)
      rev=patch.rev
    }
  }
  return {chats:3,length,updates,full,compact,savedPercent:+((1-compact/full)*100).toFixed(2)}
}
if(require.main===module) (async()=>{
  for(const count of [5,120,240])console.log(JSON.stringify(await measure(count)))
})()
module.exports={measure}
