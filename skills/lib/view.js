'use strict';
const {compact}=require('./mesh');
const {digest}=require('./store');
const {problems}=require('./feedback');

function view(store,recent=null){
  const cfg=store.config(), local=store.snapshot(), cached=store.cache();
  const ids=new Map(Object.entries(local.entries));
  const machines=[{...compact(local),status:'here'}];
  const notices=problems(recent,cfg.device,local.blocked);
  const conflicts=(recent?.conflicts||[]).filter(c=>notices.some(n=>n.id===c.id));
  for(const name of cfg.peers) {
    const fresh=recent?.snapshots?.find(s=>s.device===name);
    const failure=recent?.failures?.find(r=>r.peer===name);
    const info=fresh ? compact(fresh) : cached[name];
    const status=failure?'failed':fresh?'checked':info?'cached':'unknown';
    machines.push({...info,device:name,status,error:failure?.error});
    if (fresh) for (const [id,r] of Object.entries(fresh.entries)) if(!ids.has(id))ids.set(id,r);
  }
  const items=[];
  for(const [id,r] of ids){
    const peers=machines.filter(m=>m.versions?.[id]);
    const different=peers.filter(m=>m.versions[id].hash!==digest(r)).map(m=>m.device);
    const conflict=conflicts.find(c=>c.id===id);
    const problem=notices.find(n=>n.id===id);
    const {files,...info}=r;
    items.push({...info,resources:files?.map(f=>f.name),local:!!local.entries[id],dirty:local.blocked[id]||null,different,
      problem:problem?.text,
      conflict:conflict?.reason||null,devices:peers.map(p=>p.device)});
  }
  items.sort((a,b)=>a.title.localeCompare(b.title,'ru'));
  const unseen=[...new Set(machines.flatMap(m=>Object.keys(m.versions||{})))].filter(id=>!ids.has(id));
  return {local:cfg.device,items,machines,unseen,notices,conflicts,changes:recent?.rows||[],failures:recent?.failures||[]};
}
module.exports={view};
