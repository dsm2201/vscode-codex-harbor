'use strict'
// Explicit read-only smoke check. No titles, identifiers or message bodies
// are written to the terminal, even when a host is offline.
const {devices}=require('../connections')
const {Desk}=require('../desk')
const desk=new Desk(devices())
async function check(h){
  const host=h.spec.id
  try{
    const {data,next}=await desk.perform({action:'list',host})
    const t=data[0]
    if(!t){console.log(h.spec.name,'online, no chats');return}
    const view=await desk.perform({action:'watch',host,threadId:t.id})
    const nextView=await desk.perform({action:'watch',host,threadId:t.id})
    if(view.owned||view.turnId||view.meta.id!==t.id)throw Error('wrong owner')
    console.log(h.spec.name,{page:data.length,more:!!next,messages:view.messages.length,
      readOnly:!view.owned,sameRevision:nextView.rev===view.rev})
  }catch{console.error(h.spec.name,'read check failed');process.exitCode=1}
  finally{h.bridge.disconnect()}
}
Promise.all([...desk.hosts.values()].map(check))
