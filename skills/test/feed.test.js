'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {feed}=require('../lib/feed');
const {edit}=require('../lib/preferences');
const {createStore,digest,revision}=require('../lib/store');
const {policy}=require('../lib/subscriptions');
const {group}=require('../lib/automation');
const {recommend}=require('../lib/recommend');

const id='frontend-testing-debugging',plugin='build-web-apps',key=plugin+'/'+id;
const hash=n=>n.toString(16).padStart(40,'0');
function setup(t,device='one'){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'harbor-feed-'));
  t.after(()=>{
    assert.ok(path.dirname(home)===path.resolve(os.tmpdir())&&path.basename(home).startsWith('harbor-feed-'));
    fs.rmSync(home,{recursive:true,force:true,maxRetries:3});
  });
  const s=createStore(home),cwd=path.join(home,'project');
  s.configure(device,['one','two','three','outside'].filter(p=>p!==device));
  edit(s,c=>{c.auto=true;c.adopt=true;c.peers=s.config().peers.filter(p=>p!=='outside');});
  fs.mkdirSync(cwd);fs.writeFileSync(path.join(cwd,'index.html'),'private example');
  const map={routes:[{cwd,learn:true,skills:[]}]};
  const clock={at:1000000,rev:1,requests:0,files:0,changed:0,notes:[],urls:[],choice:null,alive:true};
  const vs={workspace:{isTrusted:true},window:{
    showWarningMessage:async(title,opts,...choices)=>{
      assert.equal(opts.modal,true);assert.ok(!opts.detail.includes('outside'));
      if(clock.before)clock.before();
      return choices[clock.choice];
    }
  },env:{openExternal:url=>clock.urls.push(url)},Uri:{parse:x=>x}};
  const service={
    async list(){
      clock.requests++;
      if(clock.list)await clock.list();
      if(clock.offline)throw Error('offline');
      return {sha:hash(clock.rev),items:[{name:plugin,category:'Разработка'}],
        skills:clock.missing?[]:[{plugin,id,tree:hash(clock.rev+100),unsupported:!!clock.unsupported}]};
    },
    async download(sha,row){
      clock.files++;assert.equal(sha,hash(clock.rev));assert.equal(row.id,id);
      const text='---\nname: '+id+'\ndescription: Check browser projects\n---\n# Browser\nVersion '+clock.rev;
      return [{name:'SKILL.md',text},...(clock.extra||[])];
    },
    async follows(base,head){return !clock.diverged&&parseInt(base,16)<parseInt(head,16);}
  };
  const make=()=>feed(vs,s,{service,now:()=>clock.at,dirty:()=>!!clock.dirty,alive:()=>clock.alive,
    map:()=>map,notify:m=>clock.notes.push(m),changed:()=>clock.changed++});
  const f=make(),state=()=>f.state(map),command=(type,args={})=>f.handle({type,key,...args},()=>{});
  const approve=async(choice=0)=>{
    await command('catalogPreview');clock.choice=choice;
    await command('catalogApprove',{token:state().preview.token});
  };
  return {s,clock,vs,f,command,make,state,approve,map,cwd};
}
test('local recommendations respect project opt-in, mute, copies, suggestion controls and actual dependencies',t=>{
  const {map,cwd}=setup(t),row=map.routes[0];
  fs.writeFileSync(path.join(cwd,'package.json'),JSON.stringify({dependencies:{next:'example','sample-package':'1','ambiguous':'2'},description:'openai'}));
  const result=recommend(map,[{id:'sample-package',plugin:'new-bundle'},{id:'ambiguous',plugin:'a'},{id:'ambiguous',plugin:'b'}]);
  assert.ok(result.has('new-bundle/sample-package'));
  assert.ok(!result.has('a/ambiguous')&&!result.has('b/ambiguous'));
  assert.equal(result.get(key).count,1);assert.ok(result.has('vercel/nextjs'));
  assert.ok(!result.has('openai-developers/openai-api-troubleshooting'));
  for(const flags of [{copy:true},{muted:true},{ambiguous:true},{learn:false},{suggest:false}]){
    assert.equal(recommend({routes:[{...row,...flags}]}).size,0);
  }
});
test('read-only recommendations, hidden choices survive restart, no arbitrary URLs or unsolicited install',async t=>{
  const {s,f,clock,vs,command,make,map,state}=setup(t);
  await assert.rejects(command('catalogOpen',{name:plugin}));
  await f.scan();assert.equal(clock.files,0);assert.equal(clock.notes.length,1);
  assert.equal(state().suggestions,1);
  await command('catalogOpen',{name:plugin,url:'https://example.invalid/'});
  assert.equal(clock.urls[0],'https://github.com/openai/plugins/tree/'+hash(1)+'/plugins/'+plugin+'/skills/'+id);
  await assert.rejects(command('catalogOpen',{name:plugin,key:'../oops'}));
  await assert.rejects(command('catalogApprove',{token:'fake'}));
  await command('catalogHide');await command('catalogHide');assert.equal(make().state(map).suggestions,0);
  await command('catalogRestore');assert.equal(state().suggestions,1);
  await command('catalogPreview');
  await command('catalogApprove',{token:state().preview.token});
  assert.equal(s.current(id).status,'absent');assert.equal(clock.changed,0);
  await command('catalogCancel');assert.equal(state().preview,undefined);
  vs.workspace.isTrusted=false;
  await assert.rejects(command('catalogPreview'));await assert.rejects(command('catalogRead'));
  clock.at+=86400000;await f.scan();assert.equal(clock.requests,1);
});
test('one daily lease for two windows, no overlap, no duplicate prompt, offline cache, retry and pause',async t=>{
  const {f,make,clock,state,command}=setup(t),other=make();
  let resolve;
  clock.list=()=>new Promise(r=>{resolve=r;});
  const pending=f.scan();
  await f.scan(true);await other.scan();assert.equal(clock.requests,1);
  resolve();await pending;delete clock.list;
  clock.at+=86400000-1;
  await other.scan();assert.equal(clock.requests,1);
  clock.at++;clock.offline=true;await f.scan();
  assert.ok(state().error);assert.equal(state().rows.length,1);
  clock.offline=false;clock.at+=1800000;
  await other.scan();assert.equal(clock.requests,3);assert.equal(clock.notes.length,1);
  await command('catalogToggle');clock.at+=86400000;await f.scan();assert.equal(clock.requests,3);
  await command('catalogToggle');assert.equal(clock.requests,4);
});
test('a scheduled check waits for an active review and a stale confirmation cannot install',async t=>{
  const {s,f,command,clock,state,make}=setup(t);
  await f.scan();clock.at+=86400000-100;
  await command('catalogPreview');const token=state().preview.token;
  clock.at+=200;clock.rev++;await f.scan();assert.equal(clock.requests,1);
  assert.equal(state().preview.token,token);
  await make().scan();clock.choice=0;
  await assert.rejects(command('catalogApprove',{token}));
  assert.equal(s.current(id).status,'absent');
});
test('corrupt subscriptions stop the feed without taking down library controls',async t=>{
  const {s,f,vs,clock,map}=setup(t);
  fs.writeFileSync(path.join(s.state,'catalog-policy.json'),'{');
  await assert.rejects(f.scan());assert.equal(clock.requests,0);
  const panel=require('../lib/control').controls(vs,s).state({...map,items:[],catalog:[],installed:[],blocked:[]});
  assert.ok(panel.catalog.damaged);assert.equal(panel.projects.length,1);
});
test('confirmed subscription follows clean revisions, saves history and never approves another source on a peer',async t=>{
  const a=setup(t),b=setup(t,'two'),c=setup(t,'three');
  const {s,f,clock,approve}=a;
  await f.scan();await approve();
  const first=s.current(id).item;
  assert.equal(revision(first).version,'1.0.0');assert.equal(policy(s).value.following[0].auto,true);
  const stores={two:b.s,three:c.s};
  const g=group(s,true,async(name,msg)=>{
    assert.deepEqual(msg.members,['one','three','two']);assert.ok(stores[name]);
    if(msg.method==='read')return stores[name].snapshot();
    if(msg.method==='apply')return stores[name].apply(msg.changes);
    return stores[name].remember(msg.items);
  });
  const send=async()=>g.commit(await g.inspect());
  assert.equal((await send()).applied.length,2);
  assert.deepEqual(b.s.current(id).item,first);assert.equal(policy(c.s).value.following.length,0);
  clock.at+=86400000;clock.rev++;await a.make().scan();
  const next=s.current(id).item;
  assert.equal(revision(next).version,'1.0.1');assert.equal(clock.changed,2);
  assert.ok(fs.existsSync(path.join(s.state,'history',digest(first)+'.json')));
  assert.equal((await send()).applied.length,2);
  assert.deepEqual(c.s.current(id).item,next);assert.equal((await g.inspect()).rows.length,0);
  await b.f.scan();assert.equal(b.state().rows[0].status,'shared');assert.equal(b.clock.files,0);
  await assert.rejects(b.command('catalogPreview'));
  await f.scan(true);assert.equal(clock.files,2);assert.equal(clock.changed,2);
  await a.command('catalogPause');clock.rev++;await f.scan(true);
  assert.equal(a.state().rows[0].status,'update');assert.equal(clock.files,2);
});
test('manual choice, missing upstream and no silent expansion of permissions',async t=>{
  const {s,f,clock,state,approve}=setup(t);
  await f.scan();await approve(1);
  clock.rev++;await f.scan(true);
  assert.equal(clock.files,1);assert.equal(state().rows[0].status,'update');
  await approve(0);assert.equal(revision(s.current(id).item).version,'1.0.1');
  clock.missing=true;await f.scan(true);
  assert.equal(state().rows[0].status,'missing');assert.equal(s.current(id).status,'clean');
});
test('changing approval for the same revision does not generate another SCS change',async t=>{
  const {s,f,clock,approve,state}=setup(t);
  await f.scan();await approve(1);
  const before=s.current(id).item;
  await approve(0);
  assert.equal(state().rows[0].auto,true);
  assert.deepEqual(s.current(id).item,before);assert.equal(clock.changed,1);
});
test('a different membership, edited files, an unsaved document or closing the window cancels confirmation',async t=>{
  for(const reason of ['membership','unsaved','closed','stale','existing']){
    const {s,f,clock,command,state}=setup(t);
    await f.scan();await command('catalogPreview');clock.choice=0;
    clock.before=()=>{
      if(reason==='membership')edit(s,c=>{c.peers=['two'];});
      if(reason==='unsaved')clock.dirty=true;
      if(reason==='closed')clock.alive=false;
      if(reason==='existing')fs.mkdirSync(path.join(s.fallback,id),{recursive:true});
      if(reason==='stale')f.close();
    };
    await assert.rejects(command('catalogApprove',{token:state().preview.token}));
    assert.equal(s.current(id).item,null);assert.equal(policy(s).value.following.length,0);
  }
});
test('automatic update stops for layout, policy, unsupported files, divergence, scope and local edits',async t=>{
  for(const reason of ['layout','policy','removed','unsupported','diverged','dirty','local','group']){
    const {clock,f,s,approve,state}=setup(t);
    const yaml={name:'agents/openai.yaml',text:'policy:\n  allow_implicit_invocation: false\n'};
    if(reason==='policy'||reason==='removed')clock.extra=[yaml];
    await f.scan();await approve();
    const current=s.current(id).item;
    clock.rev++;
    if(reason==='layout')clock.extra=[yaml];
    if(reason==='policy')clock.extra=[{...yaml,text:'policy:\n  allow_implicit_invocation: true\n'}];
    if(reason==='removed')clock.extra=[];
    if(reason==='local')fs.appendFileSync(s.skillFile(id),'my changes');
    if(reason==='group')edit(s,c=>{c.peers=['two'];});
    clock[reason]=true;
    await f.scan(true);
    assert.deepEqual(s.current(id).item,current);
    assert.equal(clock.changed,1);assert.ok(state().attention);
    assert.ok(state().rows[0].issue,reason);
  }
});
test('a change in policy can be accepted by explicitly reviewing the next version',async t=>{
  const {clock,f,s,approve,state}=setup(t);
  await f.scan();await approve();
  clock.rev++;clock.extra=[{name:'agents/openai.yaml',text:'policy:\n  allow_implicit_invocation: false\n'}];
  await f.scan(true);assert.equal(state().rows[0].status,'update');
  await approve(1);
  assert.equal(s.current(id).files.length,2);
  assert.equal(state().rows[0].status,'installed');
  assert.equal(state().attention,0);
});
