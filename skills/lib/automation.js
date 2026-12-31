'use strict';
const crypto=require('node:crypto');
const path=require('node:path');
const {check,digest}=require('./store');
const {settings}=require('./preferences');
const {learn}=require('./knowledge');
const {discover}=require('./discovery');
const {projectIndex,publish}=require('./projectSkills');
const mesh=require('./mesh');

// The SSH address book may contain devices that only receive selected exports.
// Only the exact, mutually confirmed group participates in background runs.
function group(store,automatic=false,transport=mesh.ssh,dirty=()=>false){
  function config(){
    const full=store.config(),cfg=settings(store);
    const scoped=!!cfg.scoped||cfg.peers.length>0;
    check(!automatic||scoped&&cfg.auto&&cfg.peers.length,'Автообмен выключен');
    if(!scoped)return full;
    check(cfg.peers.every(p=>full.peers.includes(p)),'Адресат отсутствует в списке SSH');
    return {device:full.device,peers:cfg.peers,members:[full.device,...cfg.peers].sort()};
  }
  const initial=config(),unchanged=()=>check(digest(config())===digest(initial),'Изменилась группа обмена');
  const unsaved=(id,item)=>{
    const file=store.skillFile(id);
    return dirty(file)||item?.files?.some(f=>dirty(path.join(path.dirname(file),f.name)));
  };
  const limited={...store,config,snapshot(){
    const snap=store.snapshot();
    for(const [id,item] of Object.entries(snap.entries))if(unsaved(id,item))snap.blocked[id]='unsaved';
    return snap;
  },apply(changes){
    unchanged();
    check(!changes.some(c=>unsaved(c.item.id,c.item)),'Открыты несохранённые навыки');
    return store.apply(changes);
  }};
  const send=(peer,req)=>{
    unchanged();
    check(initial.peers.includes(peer),'Устройство вне группы');
    return transport(peer,initial.members?{...req,members:initial.members,automatic}:req);
  };
  return {store:limited,inspect:()=>mesh.inspect(limited,send),commit:p=>mesh.commit(limited,p,send)};
}
function scanLocal(store,roots,dirty){
  let map=projectIndex(store,roots);
  const discovery=settings(store).adopt?discover(store,{apply:true,dirty,roots,map}):{updated:[],issues:[]};
  if(discovery.updated.length)map=projectIndex(store,roots);
  const local=learn(store,map,{dirty});
  local.imported=discovery.updated;
  local.issues.push(...discovery.issues);
  if(local.updated.length)map=projectIndex(store,roots);
  publish(store,roots,map);
  return {local,map};
}
// A compare-and-swap lease excludes other VS Code windows. Expiration also
// covers a killed extension host. Never remove somebody else's lock.
async function cycle(store,{roots,dirty,force=false,transport,now=()=>Date.now()}={}){
  const cfg=settings(store);
  const last=store.local('harbor-status'),time=now();
  if(last?.lease&&time<last.expires&&time>=last.started||
    !force&&time>=last?.at&&time-last.at<cfg.interval*60000)return;
  const lease=crypto.randomUUID();
  try{store.writeLocal('harbor-status',{...last,lease,started:time,expires:time+600000},last);}
  catch(err){if(err.code==='EEXIST'||store.local('harbor-status')?.lease)return;throw err;}
  let status={at:time,updates:[],issues:[],conflicts:[],failures:[],applied:0},recent;
  try{
    const {local}=scanLocal(store,roots,dirty);
    status.imported=local.imported;
    status.updates=local.updated.concat(local.imported);
    status.issues=local.issues;
    if(cfg.auto){
      const conn=group(store,true,transport,dirty);
      const preview=await conn.inspect();
      recent=preview.rows.length?await conn.commit(preview):preview;
      status.synced=now();
      status.applied=recent.applied?.length||0;
      status.conflicts=recent.conflicts;
      status.failures=recent.failures.map(x=>({peer:x.peer,error:x.error.slice(0,180)}));
      if(recent.applied?.length)publish(store,roots);
    }
  }catch(err){
    status.failures.push({peer:cfg.device,error:err.message.slice(0,180)});
  }finally{
    const current=store.local('harbor-status');
    if(current?.lease===lease)store.writeLocal('harbor-status',status,current);
  }
  return {status,recent,notify:status.conflicts.length+status.issues.length>0&&
    digest([status.conflicts,status.issues])!==digest([last?.conflicts||[],last?.issues||[]])};
}
module.exports={group,scanLocal,cycle};
