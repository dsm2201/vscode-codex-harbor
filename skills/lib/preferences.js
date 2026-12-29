'use strict';
const path=require('node:path');
const {check,alias,slug}=require('./store');
const {same}=require('../../lib/skillRoutes');
const intervals=[5,15,30,60,180];
function settings(store){
  const {device}=store.config();
  const raw=store.local?.('harbor')||{version:1,device,peers:[],projects:[]};
  const {peers,projects}=raw;
  check(raw.version===1&&raw.device===device&&Array.isArray(peers)&&peers.length<=12&&
    peers.every(alias)&&new Set([device,...peers].map(s=>s.toLowerCase())).size===peers.length+1,'Проверьте группу обмена Harbor');
  check(Array.isArray(projects)&&projects.length<=1000,'Проверьте привязки Harbor');
  const seen=new Set();
  for(const p of projects){
    check(typeof p.cwd==='string'&&path.isAbsolute(p.cwd)&&Array.isArray(p.skills)&&p.skills.length<=10&&
      p.skills.every(slug)&&!seen.has(path.normalize(p.cwd).toLowerCase()),'Проверьте привязку проекта');
    seen.add(path.normalize(p.cwd).toLowerCase());
  }
  return {...raw,interval:intervals.includes(raw.interval)?raw.interval:15,
    auto:raw.auto===true,adopt:raw.adopt===true,suggest:raw.suggest!==false};
}
function edit(store,changes){
  const prior=store.local('harbor'),cfg=settings(store);
  changes(cfg);
  store.writeLocal('harbor',cfg,prior);
  return cfg;
}
function pin(store,cwd,changes){
  return edit(store,cfg=>{
    const i=cfg.projects.findIndex(p=>same(p.cwd,cwd));
    const updated={...(cfg.projects[i]||{cwd,skills:[]}),...changes};
    check(Array.isArray(updated.skills)&&updated.skills.length<=10&&updated.skills.every(slug),'Выберите до 10 навыков');
    if(i!==-1)cfg.projects.splice(i,1);
    if(updated.skills.length||updated.learn||updated.suggest===false||updated.muted)cfg.projects.push(updated);
  });
}
module.exports={settings,edit,pin,intervals};
