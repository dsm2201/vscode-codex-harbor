'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {createStore,evolve,digest,slug,alias,revision,render,validate}=require('../lib/store');
const {inspect,commit,workerSource,plan,ssh}=require('../lib/mesh');
function sandbox(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'share-codex-test-'));
  t.after(()=>{if(path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith('share-codex-test-'))fs.rmSync(home,{recursive:true,force:true});});
  return home;
}
function make(t,device,peers=[]) {
  const store=createStore(sandbox(t));
  store.configure(device,peers);
  return store;
}
function draft(id='alpha'){
  return {id,title:'Учебный проект',description:'Когда обрабатывать события',body:'Один сигнал',sources:[{device:'one',path:'D:\\Тест\\a',kind:'Рабочая папка'}]};
}
function initial(store,id) {
  const r=evolve(draft(id),store.config().device,'Создание');
  store.save(r,null); return r;
}
function change(store,text,id='alpha') {
  const old=store.current(id).item;
  fs.writeFileSync(store.skillFile(id),render({...old,body:old.body+' '+text}));
  return store.capture(id,'Изменено на '+text);
}
function transport(devices){
  return async (peer,req)=>{
    const dest=devices[peer];
    if(!dest)throw Error('offline');
    if(req.method==='read')return dest.snapshot();
    if(req.method==='remember')return dest.remember(req.items);
    return dest.apply(req.changes);
  };
}
async function sync(store,send){return await commit(store,await inspect(store,send),send);}
test('three machines propagate additions both ways and a second pass is empty',async t=>{
  const a=make(t,'one',['two','three']),b=make(t,'two'),c=make(t,'three');
  const wire=transport({two:b,three:c});
  initial(a);initial(b,'beta');
  const before=await inspect(a,wire);
  assert.equal(c.current('alpha').status,'absent');
  assert.equal((await commit(a,before,wire)).applied.length,4);
  assert.equal((await sync(a,wire)).applied.length,0);
  assert.equal(c.cache().two.versions.beta.version,'1.0.0');
  change(c,'продолжение');
  const result=await sync(a,wire);
  assert.equal(result.applied.length,2);
  assert.deepEqual(a.current('alpha'),b.current('alpha'));
  assert.equal(revision(a.current('alpha').item).version,'1.0.1');
});
test('offline machine catches up after multiple versions',async t=>{
  const a=make(t,'one',['two','three']),b=make(t,'two'),c=make(t,'three');
  const wire=transport({two:b,three:c});initial(a);await sync(a,wire);
  change(a,'A');change(a,'B');
  const partial=await sync(a,transport({two:b}));
  assert.equal(partial.failures[0].peer,'three');
  assert.equal(a.cache().three.versions.alpha.version,'1.0.0');
  await sync(a,wire);
  assert.equal(revision(c.current('alpha').item).version,'1.0.2');
});
test('fork with same version is never overwritten, explicit merge recognises both histories',async t=>{
  const a=make(t,'one',['two','three']),b=make(t,'two'),c=make(t,'three');
  const wire=transport({two:b,three:c});initial(a);await sync(a,wire);
  const first=change(a,'A'),second=change(b,'B');
  const preview=await inspect(a,wire);
  assert.equal(preview.conflicts[0].reason,'fork');
  assert.equal(preview.rows.length,0);
  assert.equal(digest(b.current('alpha').item),digest(second));
  fs.writeFileSync(a.skillFile('alpha'),render({...first,body:'Объединено A B'}));
  a.capture('alpha','Разрешение конфликта',undefined,[second]);
  const result=await sync(a,wire);
  assert.equal(result.applied.length,2);
  assert.equal(c.current('alpha').item.body,'Объединено A B');
  assert.equal(b.current('alpha').item.log.length,4);
});
test('independent edits after preview fail the revision check and are preserved',async t=>{
  const a=make(t,'one',['two']),b=make(t,'two'),wire=transport({two:b});
  initial(a);await sync(a,wire);change(a,'A');
  const p=await inspect(a,wire);const after=change(b,'B');
  const result=await commit(a,p,wire);
  assert.equal(result.failures.length,1);
  assert.deepEqual(b.current('alpha').item,after);
});
test('outgoing changes are checked again after the preview, including remote sources and new policies',async t=>{
  const a=make(t,'one',['two','three']),b=make(t,'two'),c=make(t,'three');
  const wire=transport({two:b,three:c});
  initial(a,'alpha');initial(b,'beta');initial(a,'gamma');
  const p=await inspect(a,wire);
  change(b,'new','beta');
  const agents=path.join(a.root,'alpha','agents');fs.mkdirSync(agents);
  fs.writeFileSync(path.join(agents,'openai.yaml'),'policy:\n  allow_implicit_invocation: false\n');
  const result=await commit(a,p,wire);
  assert.equal(result.failures.length,2);
  assert.deepEqual(result.applied.sort(),['three/gamma','two/gamma']);
  assert.equal(b.current('alpha').status,'absent');
  assert.equal(c.current('alpha').status,'absent');
  assert.equal(c.current('beta').status,'absent');
  assert.equal(a.current('beta').status,'absent');
  const next=await sync(a,wire);
  assert.deepEqual(next.applied.sort(),['one/beta','three/beta']);
  assert.match(c.current('beta').item.body,/new/);
  assert.equal(next.conflicts[0].id,'alpha');
});
test('a concurrent successful exchange of the exact reviewed revision is a no-op',async t=>{
  const a=make(t,'one',['two']),b=make(t,'two'),wire=transport({two:b});
  initial(a);await sync(a,wire);
  change(a,'reviewed');
  const p=await inspect(a,wire);
  assert.deepEqual((await sync(a,wire)).applied,['two/alpha']);
  const result=await commit(a,p,async(peer,msg)=>{
    assert.notEqual(msg.method,'apply');
    return wire(peer,msg);
  });
  assert.deepEqual(result.failures,[]);assert.deepEqual(result.applied,[]);
});
test('a lost SSH acknowledgement reconciles on the next read without replaying the write',async t=>{
  const a=make(t,'one',['two']),b=make(t,'two'),send=transport({two:b});
  const first=initial(a);let writes=0;
  const drop=async(peer,msg)=>{
    const result=await send(peer,msg);
    if(msg.method==='apply'){writes++;throw Error('connection closed');}
    return result;
  };
  assert.equal((await sync(a,drop)).failures.length,1);
  assert.deepEqual(b.current('alpha').item,first);
  const next=await sync(a,drop);
  assert.deepEqual(next.applied,[]);assert.deepEqual(next.failures,[]);assert.equal(writes,1);
});
test('edited Markdown blocks sync, including secret-looking content, until recorded',async t=>{
  const a=make(t,'one',['two']),b=make(t,'two'),wire=transport({two:b});
  initial(a);await sync(a,wire);
  const old=a.current('alpha').item;
  fs.writeFileSync(a.skillFile('alpha'),render({...old,body:'password=synthetic-value'}));
  assert.throws(()=>a.capture('alpha','Правка'),/секрет/);
  const p=await inspect(a,wire);
  assert.equal(p.rows.length,0);
  assert.equal(p.conflicts.length,1);
  assert.equal(JSON.stringify(a.snapshot()).includes('synthetic-value'),false);
});
test('only managed skills transfer. Side files, missing and unrelated skills are left alone',async t=>{
  const a=make(t,'one',['two']),b=make(t,'two'),wire=transport({two:b});
  initial(a); initial(a,'beta');
  fs.mkdirSync(path.dirname(b.skillFile('alpha')),{recursive:true});
  fs.writeFileSync(b.skillFile('alpha'),'local unrelated');
  fs.writeFileSync(path.join(path.dirname(a.skillFile('beta')),'.env'),'not included');
  const p=await sync(a,wire);
  assert.equal(p.conflicts.length,1);
  assert.equal(fs.readFileSync(b.skillFile('alpha'),'utf8'),'local unrelated');
  assert.deepEqual(fs.readdirSync(path.dirname(b.skillFile('beta'))),['SKILL.md']);
  fs.unlinkSync(b.skillFile('beta'));
  assert.equal((await inspect(a,wire)).conflicts.length,2);
});
test('invalid path, reserved file names, option injection and hidden fields are rejected',()=>{
  for(const name of ['../test','test.length','C:\\dir','COM1','lpt1','-v','nul','abc-','a/b','A','a\n'])assert.throws(()=>slug(name));
  for(const host of ['-oSomething','a;b','abc x','a@b','a\\b','a\nb'])assert.throws(()=>alias(host));
  assert.throws(()=>validate({...evolve(draft(),'one','note'),extra:'X'}));
  assert.throws(()=>evolve({...draft(),description:'<unsafe>'},'one','note'));
  assert.throws(()=>evolve(draft(),'one','note',null,[],'1'));
});
test('managed directories cannot escape through symbolic links or junctions',t=>{
  const a=make(t,'one'), outside=sandbox(t);
  initial(a);
  fs.symlinkSync(outside,path.join(a.root,'beta'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>initial(a,'beta'));
  assert.deepEqual(fs.readdirSync(outside),[]);
});
test('catalog regenerated and old revisions saved outside Codex roots',t=>{
  const a=make(t,'one');initial(a,'share-codex-skills');const first=initial(a);
  change(a,'update');a.index();
  const catalog=path.join(a.root,'share-codex-skills','references','catalog.md');
  assert.match(fs.readFileSync(catalog,'utf8'),/\$alpha .*1\.0\.1/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a.state,'history',digest(first)+'.json'),'utf8')),first);
});
test('the exact node stdin program supports Cyrillic, new peer, unknown machine rejection and strict JSON transfer',t=>{
  const home=sandbox(t);
  function run(request){
    const res=spawnSync(process.execPath,['-'],{input:workerSource(request),env:{...process.env,HOME:home,USERPROFILE:home},encoding:'utf8'});
    assert.equal(res.status,0,res.stderr);return JSON.parse(res.stdout);
  }
  const item=evolve({...draft(),body:'Русский текст \x60$()\x24{no}\x60'},'one','Новый');
  assert.equal(run({method:'read',peer:'two'}).value.device,'two');
  assert.deepEqual(run({method:'apply',peer:'two',changes:[{item,expected:null}]}).value.snap.entries.alpha,item);
  assert.match(run({method:'read',peer:'other'}).error,/Имя/);
  assert.equal(run({method:'remove',peer:'two'}).error,'Unknown action');
});
test('configuration change after preview aborts writes',async t=>{
  const a=make(t,'one',['two']),b=make(t,'two'),wire=transport({two:b});
  initial(a);const p=await inspect(a,wire);a.configure('one',[]);
  await assert.rejects(commit(a,p,wire));
  assert.equal(b.current('alpha').status,'absent');
  assert.throws(()=>plan([a.snapshot(),a.snapshot()]));
});

function largeChange(id) {
  // Keep the high-entropy payload reproducible. Random base64 occasionally
  // spells a credential prefix and correctly trips the real secret filter.
  const blocks=Array.from({length:657},(_,i)=>require('node:crypto').createHash('sha256').update(id+'/'+i).digest());
  const body='Проверка кириллицы 📝 '+Buffer.concat(blocks,21000).toString('base64');
  return {item:evolve({...draft(id),body},'one','Снимок'),expected:null};
}
function isolatedWorker(home,after) {
  return async (peer,source)=>{
    assert.equal(peer,'two');
    assert.ok(Buffer.byteLength(source)<=72*1024);
    const res=spawnSync(process.execPath,['-'],{input:source,env:{...process.env,HOME:home,USERPROFILE:home},encoding:'utf8'});
    assert.equal(res.status,0,res.stderr);
    assert.ok(Buffer.byteLength(res.stdout)<32*1024);
    return after ? after(res.stdout) : res.stdout;
  };
}
test('large SSH apply splits requests and gets remaining pages by read only',async t=>{
  const home=sandbox(t), send=isolatedWorker(home);
  const changes=['alpha','beta','gamma'].map(largeChange);
  const {snap,errors}=await ssh('two',{method:'apply',group:['one'],changes},send);
  assert.deepEqual(errors,[]);
  assert.deepEqual(Object.values(snap.entries),changes.map(c=>c.item));
  assert.equal(snap.device,'two');
  assert.ok(Date.parse(snap.at));
  const read=await ssh('two',{method:'read'},send);
  assert.deepEqual(read.entries,snap.entries);
  const retry=await ssh('two',{method:'apply',changes:[changes[0]]},send);
  assert.deepEqual(retry.errors.map(e=>e.id),['alpha']);
  assert.deepEqual(retry.snap.entries,snap.entries);
});
test('SSH refuses to join pages across a concurrent change or a damaged reply',async t=>{
  const home=sandbox(t),store=createStore(home);
  store.configure('two',[]);
  store.save(largeChange('alpha').item,null);
  let first=true;
  const edit=isolatedWorker(home,raw=>{
    if(first) {first=false; initial(store,'beta');}
    return raw;
  });
  await assert.rejects(ssh('two',{method:'read'},edit),/изменилась/);
  const corrupt=isolatedWorker(home,raw=>{
    const page=JSON.parse(raw);
    page.part=(page.part[0]==='A'?'B':'A')+page.part.slice(1);
    return JSON.stringify(page);
  });
  await assert.rejects(ssh('two',{method:'read'},corrupt),/Неполный ответ/);
});
