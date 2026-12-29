#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createStore,evolve,revision,slug,check} = require('./lib/store');
const {compact} = require('./lib/mesh');
const {group} = require('./lib/automation');
const store=createStore();

async function main([action, ...args]) {
  if (action==='configure') {
    store.configure(args[0],args.slice(1));
    console.log(store.config());
  } else if (action==='import') {
    const list=JSON.parse(fs.readFileSync(args[0],'utf8').replace(/^\uFEFF/,''));
    const additions=[], skipped=[];
    for(const {id,title,description,body,sources,note} of list) {
      if(store.current(id).status!=='absent'){skipped.push(id);continue;}
      const item=evolve({id,title,description,body,sources},store.config().device,note);
      additions.push({item,expected:null});
    }
    check(new Set(additions.map(c=>c.item.id)).size===additions.length,'Повтор имени в файле');
    const {errors,snap}=store.apply(additions);
    console.log(JSON.stringify({added:additions.length-errors.length,skipped,errors,total:Object.keys(snap.entries).length},null,2));
    if(errors.length) process.exitCode=1;
  } else if(action==='record') {
    const [id,note,version]=args;
    console.log(revision(store.capture(slug(id),note,version)));
    store.index();
  } else if(action==='search'||action==='list') {
    const terms=args.join(' ').toLowerCase().split(/\s+/).filter(Boolean);
    const snap=store.snapshot();
    for(const r of Object.values(snap.entries)){
      const s=[r.id,r.title,r.description,r.body,...r.sources.flatMap(x=>[x.device,x.path])].join(' ').toLowerCase();
      if(terms.every(t=>s.includes(t))) console.log('$'+r.id,revision(r).version,snap.blocked[r.id]||'',r.title,'·',r.description);
    }
  } else if (action==='discover') {
    const apply=args[0]==='--apply';
    const {pending,updated,issues}=require('./lib/discovery').discover(store,{apply});
    if(apply)require('./lib/projectSkills').publish(store);
    console.log(JSON.stringify({pending,updated,issues},null,2));
    if(issues.length)process.exitCode=2;
  } else if (action==='index') {store.index();}
  else if(action==='status') console.log(JSON.stringify({config:store.config(),here:compact(store.snapshot()),cache:store.cache()},null,2));
  else if(action==='preview'||action==='sync') {
    const conn=group(store),p=await conn.inspect();
    const report={devices:p.snapshots.map(s=>[s.device,s.computer,Object.keys(s.entries).length]),changes:p.rows,conflicts:p.conflicts,failures:p.failures};
    console.log(JSON.stringify(report,null,2));
    if(action==='sync' && args[0]==='--apply'){
      const {applied,conflicts,failures}=await conn.commit(p);
      console.log(JSON.stringify({applied:applied.length,conflicts,failures},null,2));
      if(conflicts.length||failures.length) process.exitCode=2;
    }
  } else console.log('node cli.js configure DEVICE [SSH_ALIAS ...] | import skills.json | list | search TERMS | record ID "NOTE" [VERSION] | status | preview | sync --apply | index | discover [--apply]');
}
main(process.argv.slice(2)).catch(e=>{ console.error(e.message);process.exitCode=1; });
