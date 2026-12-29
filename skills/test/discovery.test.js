'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createStore,digest,packages,validate,revision,render}=require('../lib/store');
const {discover}=require('../lib/discovery');
const {plan,ssh}=require('../lib/mesh');
const {cycle,group}=require('../lib/automation');
const {view}=require('../lib/view');
const {edit}=require('../lib/preferences');
const {ChatProjects}=require('../../lib/chatProjects');
function fixture(t,device='one'){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'harbor-native-'));
  t.after(()=>{if(path.dirname(home)===path.resolve(os.tmpdir())&&path.basename(home).startsWith('harbor-native-'))fs.rmSync(home,{recursive:true,force:true});});
  const store=createStore(home);
  store.configure(device,['one','two','three','extra'].filter(p=>p!==device));
  const root=path.join(home,'it'),cwd=path.join(root,'Example');
  fs.mkdirSync(cwd,{recursive:true});
  const enable=()=>edit(store,c=>{c.adopt=true;c.auto=true;c.peers=store.config().peers.filter(p=>p!=='extra');});
  const scan=(opts={})=>discover(store,{roots:[root],...opts});
  return {home,store,root,cwd,enable,scan,adopt:()=>scan({apply:true}),projects:new ChatProjects(home,{home,roots:[root]})};
}
const skill=(id='example')=>'\uFEFF---\r\nname: '+id+'\r\ndescription: "Тестовый навык"\r\n---\r\n# Пример\r\n\r\nПроверка.\r\n';
const yaml='interface:\n  display_name: "Тест"\npolicy:\n  allow_implicit_invocation: true\n';
function seed(f,id='example',base=f.store.root){
  const dir=path.join(base,id);
  const write=(name,body)=>{
    const dest=path.join(dir,name);
    fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);return dest;
  };
  const main=write('SKILL.md',skill(id)),agent=write('agents/openai.yaml',yaml);
  return {dir,main,agent,write};
}
test('preview never mutates. Native enrollment preserves bytes, metadata, source and relative resources',t=>{
  const f=fixture(t),s=seed(f);
  s.write('references/пример.md','пример\n');
  const before=fs.statSync(s.main),preview=f.scan();
  assert.equal(preview.pending.length,1);assert.equal(f.store.current('example').status,'external');
  assert.equal(f.store.local('harbor'),null);
  assert.deepEqual(f.adopt().updated,['example']);
  assert.deepEqual(f.adopt().updated,[]);
  const result=f.store.current('example');
  assert.equal(result.status,'clean');
  assert.equal(result.item.sources[0].path,f.cwd);
  assert.equal(render(result.item),skill());
  assert.equal(result.files.length,3);
  assert.equal(fs.statSync(s.main).mtimeMs,before.mtimeMs);
  assert.equal(fs.statSync(s.main).ino,before.ino);
  assert.equal(fs.readFileSync(s.agent,'utf8'),yaml);
  assert.deepEqual(f.store.snapshot().external,[]);
  assert.equal(view(f.store).items[0].resources.length,3);
  assert.equal(JSON.stringify(view(f.store)).includes('allow_implicit_invocation'),false);
});
test('alternate user root stays in place. System folders, name collisions, hard links and reserved ids',t=>{
  const f=fixture(t);
  const s=seed(f,'example',f.store.fallback);
  seed(f,'.system',f.store.fallback);
  const other=seed(f,'dupe',f.store.fallback);seed(f,'dupe');
  const link=seed(f,'linked');fs.linkSync(link.main,path.join(f.home,'linked'));
  seed(f,'harbor-notes-fake');seed(f,'_bad');
  const r=f.adopt();assert.deepEqual(r.updated,['example']);assert.equal(r.issues.length,4);
  assert.equal(f.store.skillFile('example'),s.main);
  assert.equal(f.projects.skill('example').path,s.main);
  assert.equal(fs.existsSync(path.join(f.store.root,'example')),false);
  assert.equal(fs.readFileSync(other.main,'utf8'),skill('dupe'));
  assert.equal(f.projects.skill('dupe'),undefined);
  assert.equal(f.store.snapshot().external.includes('.system'),false);
});
test('no partial import of malformed, secret, oversize, non-UTF8 or executable folders',t=>{
  const f=fixture(t);
  const inputs=[['SKILL.md','no metadata'],['SKILL.md',skill('wrong')],['.env','example'],
    ['references/a.txt','password=synthetic-value'],['agents/openai.yaml','token: synthetic-value'],
    ['references/large.md','a'.repeat(200000)],['references/b.txt',Buffer.from([255,0,37])],
    ['scripts/tool.sh','test'],['references/id.txt','Bearer synthetic-value']];
  inputs.forEach(([file,text],i)=>seed(f,'a'+i).write(file,text));
  seed(f);
  const r=f.adopt();
  assert.deepEqual(r.updated,['example']);assert.equal(r.issues.length,inputs.length);
  assert.ok(!JSON.stringify([r,f.store.snapshot()]).includes('synthetic-value'));
  assert.deepEqual(f.store.snapshot().external.sort(),inputs.map((_,i)=>'a'+i));
});
test('native transfer validates record metadata, duplicate names, traversal, secrets and links',t=>{
  const a=fixture(t),b=fixture(t,'two');
  seed(a);a.adopt();
  const native=a.store.current('example').item;
  for(const name of ['../foo','C:/invalid','agents\\openai.yaml','references/../out.md','references/NUL.md','references/link.md:other','references/a.md.','references/.hidden.md','references/a.exe','references/CON.txt']){
    assert.throws(()=>validate({...native,files:[...native.files,{name,text:'example'}]}));
  }
  assert.throws(()=>validate({...native,title:'wrong'}));
  assert.throws(()=>validate({...native,sources:[{device:'one',path:a.cwd,kind:'token: synthetic-value'}]}));
  assert.throws(()=>validate({...native,files:[...native.files,...native.files]}));
  assert.throws(()=>validate({...native,files:[...native.files,{name:'references/file.md',text:'password=synthetic-value'}]}));
  const folder=path.join(b.home,'outside');
  fs.mkdirSync(folder);fs.mkdirSync(b.store.root,{recursive:true});
  fs.symlinkSync(folder,path.join(b.store.root,'example'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>b.store.save(native,null));
  assert.deepEqual(fs.readdirSync(folder),[]);
});
test('independent identical imports converge deterministically. Different agent policy requires review',t=>{
  const a=fixture(t),b=fixture(t,'two'),c=fixture(t,'three');
  const x=seed(a),y=seed(b);a.adopt();b.adopt();
  const snaps=[a,b,c].map(f=>f.store.snapshot()),merge=plan(snaps),other=plan([...snaps].reverse());
  assert.equal(merge.conflicts.length,0);
  assert.equal(digest(merge.updates.get('one')),digest(other.updates.get('one')));
  for(const f of [a,b,c])assert.deepEqual(f.store.apply(merge.updates.get(f.store.config().device)).errors,[]);
  assert.deepEqual(plan([a,b,c].map(f=>f.store.snapshot())).rows,[]);
  x.write('agents/openai.yaml',yaml.replace('true','false'));
  y.write('agents/openai.yaml',yaml.replace('Тест','Пример'));
  a.adopt();b.adopt();
  const fork=plan([a,b,c].map(f=>f.store.snapshot()));
  assert.deepEqual(fork.conflicts,[{id:'example',reason:'fork'}]);assert.equal(fork.rows.length,0);
  assert.equal(a.projects.skill('example'),undefined);
  assert.equal(fs.readFileSync(y.agent,'utf8'),yaml.replace('Тест','Пример'));
  const chosen=a.store.capture('example','После сравнения',undefined,[b.store.current('example').item]);
  assert.equal(chosen.files[1].text,yaml.replace('true','false'));
  assert.equal(plan([a,b,c].map(f=>f.store.snapshot())).conflicts.length,0);
});
test('a manual merge must include files added on either branch',t=>{
  const a=fixture(t),b=fixture(t,'two'),x=seed(a),y=seed(b);
  x.write('references/local.md','one');y.write('references/remote.md','two');
  a.adopt();b.adopt();
  const initial=a.store.current('example').item,remote=b.store.current('example').item;
  const merge=()=>a.store.capture('example','После сравнения',undefined,[remote]);
  assert.throws(merge,/references\/remote\.md/);
  assert.deepEqual(a.store.current('example').item,initial);
  assert.equal(plan([a.store.snapshot(),b.store.snapshot()]).conflicts.length,1);
  x.write('references/remote.md','two');
  const combined=merge();
  b.store.save(combined,digest(remote));
  assert.equal(b.store.current('example').files.length,4);
  assert.deepEqual(plan([a.store.snapshot(),b.store.snapshot()]).rows,[]);
});
test('local edits, changed previews, missing files and a failed metadata write never erase originals',t=>{
  const a=fixture(t),b=fixture(t,'two'),x=seed(a);
  const old=a.scan().pending[0];x.write('agents/openai.yaml',yaml+'# changed');
  assert.throws(()=>a.store.register('example',old));
  assert.deepEqual(a.scan({apply:true,dirty:p=>p===x.agent}).updated,[]);
  a.adopt();const first=a.store.current('example').item;
  b.store.save(first,null);
  x.write('agents/openai.yaml',yaml+'# new');a.adopt();
  const second=a.store.current('example').item;
  assert.equal(revision(second).version,'1.0.1');
  assert.equal(digest(JSON.parse(fs.readFileSync(path.join(a.store.state,'history',digest(first)+'.json')))),digest(first));
  const target=path.dirname(b.store.skillFile('example'));
  assert.throws(()=>packages.install(target,b.store.state,second,first,()=>{throw Error('interrupted');}),/interrupted/);
  assert.equal(b.store.current('example').status,'clean');
  fs.appendFileSync(path.join(target,'agents','openai.yaml'),'\n# local');
  assert.throws(()=>b.store.save(second,digest(first)));
  assert.match(fs.readFileSync(path.join(target,'agents','openai.yaml'),'utf8'),/# local/);
  fs.unlinkSync(x.agent);
  assert.equal(a.adopt().issues.length,1);
  assert.equal(a.store.current('example').status,'edited');
  fs.renameSync(x.dir,path.join(a.home,'keep'));
  assert.match(a.adopt().issues[0].reason,/Папка навыка отсутствует/);
  assert.equal(a.store.current('example').status,'missing');
  assert.equal(plan([a.store.snapshot(),b.store.snapshot()]).rows.length,0);
});
test('recurring three-way exchange uses the exact SSH worker, respects scope, captures updates and stabilizes',async t=>{
  const a=fixture(t),b=fixture(t,'two'),c=fixture(t,'three'),x=seed(a);
  const hosts={two:b,three:c},calls=[];
  const opts={roots:[a.root],force:true,transport:(peer,req)=>ssh(peer,req,async(_,source)=>{
    calls.push(peer);const home=hosts[peer].home;
    return execFileSync(process.execPath,['-'],{input:source,env:{...process.env,HOME:home,USERPROFILE:home},encoding:'utf8'});
  })};
  assert.deepEqual((await cycle(a.store,opts)).status.updates,[]);
  for(const f of [a,b,c])f.enable();
  const result=await cycle(a.store,opts);
  assert.deepEqual(result.status.failures,[]);assert.equal(result.status.applied,2);
  assert.deepEqual(result.status.imported,['example']);
  assert.equal((await cycle(a.store,opts)).status.applied,0);
  x.write('references/doc.md','Extra details');x.write('agents/openai.yaml',yaml+'# renewed');
  assert.equal((await cycle(a.store,opts)).status.applied,2);
  for(const f of [b,c]){
    assert.equal(f.store.current('example').status,'clean');
    assert.equal(digest(f.store.current('example').item),digest(a.store.current('example').item));
    assert.deepEqual(f.adopt().updated,[]);
  }
  assert.ok(calls.length>0&&!calls.includes('extra'));
  assert.equal((await group(a.store,true,opts.transport).inspect()).rows.length,0);
});
