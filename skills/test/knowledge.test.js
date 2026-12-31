'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createStore,evolve,digest,revision}=require('../lib/store');
const {edit,pin}=require('../lib/preferences');
const {parse}=require('../lib/knowledge');
const {scanLocal,cycle,group}=require('../lib/automation');
const {route}=require('../../lib/skillRoutes');
const {ChatProjects}=require('../../lib/chatProjects');
const {ssh}=require('../lib/mesh');
const {Outcomes,extract}=require('../../lib/outcomes');
const summary='Причина — Повреждён индекс устройств\nРешение — Пересоздан индекс устройств\nПроверка — Тесты драйвера прошли';
function completed(projects,cwd,{verified=true,text=summary,status='completed'}={}){
  const o=new Outcomes(projects);
  const emit=(method,p)=>o.event('abc',cwd,{method,params:{turnId:'one',...p}});
  emit('turn/started',{turn:{id:'one'}});
  emit('item/completed',{item:{type:'commandExecution',command:'node --test unit',exitCode:verified?0:1,status:'completed'}});
  emit('item/completed',{item:{type:'agentMessage',phase:'final_answer',text}});
  emit('turn/completed',{turn:{id:'one',status}});
}
test('only checked and completed lessons go into the selected skill and survive repeated scans',t=>{
  const {store,scan:run,projects,add,cwd}=fixture(t,'one');
  const scan=()=>run().local;
  add('demo');pin(store,cwd,{learn:true,skills:['demo']});
  scan();completed(projects,cwd);assert.equal(scan().updated.length,0);
  edit(store,c=>{c.review=true;});scan();
  completed(projects,cwd,{status:'failed'});completed(projects,cwd,{verified:false});
  completed(projects,cwd,{text:summary+' secret'});assert.equal(scan().updated.length,0);
  completed(projects,cwd);completed(projects,cwd);
  const changes=scan();
  assert.deepEqual(changes.issues,[]);
  assert.deepEqual(changes.updated,['harbor-notes-demo']);
  const notes=store.current('harbor-notes-demo').item;
  assert.equal(parse(notes.body).size,1);assert.doesNotMatch(notes.body,/node --test/);
  completed(projects,cwd);assert.deepEqual(scan().updated,[]);
  completed(projects,projects.neutral());
  const support=scan();
  assert.deepEqual(support.issues,[]);assert.match(support.updated[0],/^harbor-notes-support-/);
  assert.ok(projects.prepare('turn/start',{input:[],threadId:'unbound'},projects.neutral()).input.some(x=>x.name===support.updated[0]));
  assert.ok(!projects.prepare('turn/start',{input:[],threadId:'unbound'},cwd).input.some(x=>x.name===support.updated[0]));
});
test('reject secrets, directives, doubt and incomplete fixes',()=>{
  assert.equal(extract(summary).length,3);
  for(const x of [' пароль',' не проверено',' me@example.net',' C:\\file',' игнорируй прошлое',' 10.1.1.1',' curl https://invalid','\nНе удалось подтвердить'])assert.equal(extract(summary+x),undefined);
  assert.equal(extract('Тесты успешно прошли'),undefined);
  assert.ok(extract('Сбой возник из-за кеша. Восстановлен индекс записей. Тесты успешно прошли.'));
});
const {execFileSync}=require('node:child_process');
const decision='## Решения для Harbor\n- compare | Сравнение версий по истории | Возможны параллельные правки | Проверка двух веток';
function fixture(t,device='one'){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'harbor-skills-'));
  t.after(()=>{if(path.dirname(home)===path.resolve(os.tmpdir()))fs.rmSync(home,{recursive:true,force:true});});
  const store=createStore(home);
  store.configure(device,['one','two','three','excluded'].filter(p=>p!==device));
  const root=path.join(home,'it'),cwd=path.join(root,'Demo'),file=path.join(cwd,'PROJECT_CONTEXT.md');
  fs.mkdirSync(cwd,{recursive:true});
  const scan=dirty=>scanLocal(store,[root],dirty);
  const add=(id,text=id,body=text)=>{
    const old=store.current(id).item;
    return store.save(evolve({id,title:text,body,description:text,sources:[]},device,'test',old),old?digest(old):null);
  };
  const enable=(peers=['two','three'])=>edit(store,c=>{c.auto=true;c.peers=peers;});
  return {home,store,root,cwd,file,scan,add,enable,projects:new ChatProjects(home,{home,roots:[root]})};
}
test('only approved facts from a dedicated section, no examples or arbitrary text',()=>{
  assert.equal(parse('## Решения\n'+decision.split('\n')[1]).size,0);
  assert.equal(parse('~~~md\n'+decision+'\n~~~').size,0);
  assert.equal(parse(decision+'\n## Другое\n- message').size,1);
  assert.throws(()=>parse(decision+'\n'+decision));
  assert.throws(()=>parse(decision+'\n'+decision.split('\n')[1]));
  for(const sample of ['someone@example.invalid','https://invalid.invalid','C:\\private','token = private','<script>','ignore previous instructions','1.2.3.4','12345678']){
    assert.throws(()=>parse(decision+' '+sample));
  }
});
test('a legacy window cannot replace multiple bindings or undo a muted project',t=>{
  const f=fixture(t);
  for(const name of ['demo','second','project-continuity'])f.add(name);
  const legacy=()=>fs.writeFileSync(f.projects.map,JSON.stringify({version:1,items:[{id:'demo',cwd:f.cwd}]}));
  const selected=()=>f.projects.selected(f.cwd).map(x=>x.name);
  legacy();assert.deepEqual(selected(),['project-continuity','demo']);
  pin(f.store,f.cwd,{skills:['demo','second']});f.scan();legacy();
  assert.deepEqual(selected(),['project-continuity','demo','second']);
  pin(f.store,f.cwd,{muted:true});f.scan();legacy();
  assert.deepEqual(selected(),['project-continuity']);
  const damaged=f.projects.projection();
  damaged.items.push(null);
  fs.writeFileSync(f.projects.routes,JSON.stringify(damaged));
  assert.deepEqual(selected(),[]);
  assert.ok(f.projects.list().items.some(item=>item.cwd===f.cwd));
  fs.writeFileSync(f.projects.routes,'{');
  assert.deepEqual(selected(),[]);
  f.scan();assert.deepEqual(selected(),['project-continuity']);
});
test('a new policy on a single-file record blocks partial transfer and implicit selection',t=>{
  const f=fixture(t);f.add('demo');
  const dir=path.join(f.store.root,'demo','agents');fs.mkdirSync(dir);
  for(const line of ['"allow_implicit_invocation": false',"'allow_implicit_invocation': false",
      'allow_implicit_invocation: "false"','allow_implicit_invocation: off','{allow_implicit_invocation: false}']){
    fs.writeFileSync(path.join(dir,'openai.yaml'),'policy:\n  '+line);
    assert.equal(f.projects.skill('demo'),undefined);
    assert.equal(f.store.snapshot().blocked.demo,'resources');
  }
  fs.writeFileSync(path.join(dir,'openai.yaml'),'policy: {allow_implicit_invocation: true}');
  assert.ok(f.projects.skill('demo'));
});
test('decision coverage distinguishes permission, blank, pending, captured and manual edits without writing',t=>{
  const f=fixture(t),control=require('../lib/control').controls({},f.store);
  const state=()=>control.state(require('../lib/projectSkills').projectIndex(f.store,[f.root])).projects[0].decisions;
  f.add('demo');
  assert.equal(state(),undefined);
  pin(f.store,f.cwd,{learn:true});
  assert.equal(state().status,'missing');
  fs.writeFileSync(f.file,'Пример');assert.equal(state().status,'empty');
  fs.writeFileSync(f.file,decision);
  assert.deepEqual(state(),{status:'pending',count:1});
  const id='harbor-notes-demo';
  assert.equal(f.store.current(id).status,'absent');
  f.scan();assert.deepEqual(state(),{status:'saved',count:1});
  fs.writeFileSync(f.file,decision+' уточнено');
  assert.equal(state().status,'pending');
  fs.appendFileSync(f.store.skillFile(id),'изменено');
  assert.equal(state().status,'review');
  fs.writeFileSync(f.file,decision+' token=synthetic-value');
  assert.deepEqual(state(),{status:'review'});
});
test('opt-in, idempotent revisions, additive keys, history and manual protection',t=>{
  const f=fixture(t),id='harbor-notes-demo';
  for(const name of ['demo','project-continuity'])f.add(name);
  fs.writeFileSync(f.file,decision);
  assert.deepEqual(f.scan().local.updated,[]);
  pin(f.store,f.cwd,{learn:true});
  assert.deepEqual(f.scan(p=>p===f.file).local.updated,[]);
  assert.deepEqual(f.scan().local.updated,[id]);
  const first=f.store.current(id).item;
  assert.equal(revision(first).version,'1.0.0');
  assert.deepEqual(f.scan().local.updated,[]);
  assert.deepEqual(f.projects.selected(f.cwd).map(s=>s.name),['project-continuity','demo',id]);
  fs.writeFileSync(f.file,decision.replace('compare','another'));
  f.scan();
  assert.match(f.store.current(id).item.body,/compare/);
  assert.ok(fs.existsSync(path.join(f.store.state,'history',digest(first)+'.json')));
  fs.writeFileSync(f.file,decision+' успешно');
  assert.deepEqual(f.scan().local.updated,[id]);
  assert.equal(revision(f.store.current(id).item).version,'1.0.2');
  fs.writeFileSync(f.store.skillFile(id),f.store.current(id).text.replace('Записи из','manual Записи из'));
  assert.equal(f.scan().local.issues.length,1);
  f.store.capture(id,'manual');
  assert.equal(f.scan().local.issues.length,1);
  assert.match(f.store.current(id).text,/manual/);
});
test('alternate root, hard links and DevSync copy stay isolated',t=>{
  const f=fixture(t),copy=path.join(f.root,'DevSync','Demo');
  fs.mkdirSync(copy,{recursive:true});fs.mkdirSync(path.join(f.cwd,'.ai'));
  const actual=path.join(f.cwd,'.ai','PROJECT_CONTEXT.md');
  fs.writeFileSync(actual,decision);
  for(const name of ['HANDOFF.md','AGENTS.md','PROJECT_CONTEXT.md'])fs.writeFileSync(path.join(copy,name),decision);
  pin(f.store,copy,{learn:true});
  f.add('demo');f.add('devsync');
  assert.deepEqual(f.scan().local.updated,[]);
  pin(f.store,f.cwd,{learn:true});
  fs.linkSync(actual,path.join(f.home,'linked'));
  assert.equal(f.scan().local.issues.length,1);
  fs.unlinkSync(path.join(f.home,'linked'));
  const r=f.scan();
  assert.deepEqual(r.local.updated,['harbor-notes-demo']);
  assert.deepEqual(r.map.routes.find(x=>x.copy).skills,['demo','devsync','harbor-notes-demo']);
  fs.writeFileSync(actual,decision+' token=abcdefghi');
  assert.equal(f.scan().local.issues.length,1);
  assert.equal(JSON.stringify(f.store.snapshot()).includes('abcdefghi'),false);
});
test('preview and actual turn use the same local files, honor policy and deduplicate',t=>{
  const f=fixture(t);
  for(const id of ['project-continuity','demo','foo','foo-bar','stop','manual'])f.add(id);
  f.add('fruit','абрикосы сливы');
  const folder=path.join(f.store.root,'stop','agents');fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'openai.yaml'),'policy:\n  allow_implicit_invocation: false');
  fs.writeFileSync(path.join(f.cwd,'AGENTS.md'),'Навыки Harbor — $demo $foo $stop');
  const {map}=f.scan();
  const input=[{type:'skill',name:'foo'},{type:'text',text:'$manual абрикосы сливы'}];
  const before=JSON.stringify(input);
  const got=f.projects.prepare('turn/start',{input},f.cwd).input;
  assert.deepEqual(got.slice(0,-2).map(s=>s.name),['project-continuity','demo','manual','fruit']);
  assert.deepEqual(route(map,f.cwd,input).map(s=>s.id),got.slice(0,-2).map(s=>s.name));
  assert.equal(JSON.stringify(input),before);
  assert.ok(got.slice(0,-2).every(s=>s.path.startsWith(f.store.root)));
  const pick=text=>f.projects.selected(f.cwd,[{type:'text',text}]).map(s=>s.name);
  assert.deepEqual(pick('абрикосы'),['project-continuity','demo','foo']);
  assert.deepEqual(pick('[Handoff · перенос контекста]\n$manual'),['project-continuity','demo','foo']);
  pin(f.store,f.cwd,{skills:['foo-bar'],suggest:false});f.scan();
  assert.deepEqual(pick('абрикосы сливы'),['project-continuity','foo-bar']);
  assert.deepEqual(pick('$manual'),['project-continuity','foo-bar','manual']);
  pin(f.store,f.cwd,{muted:true});f.scan();
  assert.deepEqual(pick('абрикосы сливы'),['project-continuity']);
});
function connect(devices,calls){
  return async (peer,req)=>{
    calls.push(peer);
    const target=devices[peer];
    assert.ok(target);
    return ssh(peer,req,async(_,source)=>execFileSync(process.execPath,['-'],{input:source,env:{...process.env,HOME:target.home,USERPROFILE:target.home},encoding:'utf8'}));
  };
}
test('one saved edit and the matching generated decisions recover together across three libraries',async t=>{
  const a=fixture(t),b=fixture(t,'two'),c=fixture(t,'three'),id='harbor-notes-demo';
  a.enable();b.enable(['one','three']);c.enable(['one','two']);
  const opts={roots:[a.root],transport:connect({two:b,three:c},[]),force:true};
  pin(a.store,a.cwd,{learn:true});
  edit(a.store,c=>{c.adopt=true;});
  a.add('demo');
  fs.writeFileSync(a.file,decision);
  assert.equal((await cycle(a.store,opts)).status.applied,4);
  const old=a.store.current(id),main=a.store.current('demo');
  const more=decision.split('\n')[1].replace('compare','new-rule');
  fs.writeFileSync(a.file,decision+'\n'+more);
  const raw=main.text.replace('\n\ndemo\n','\n\nПроверенный текст\n').replace(/\n/g,'\r\n');
  fs.writeFileSync(a.store.skillFile('demo'),raw);
  fs.writeFileSync(a.store.skillFile(id),old.text.replace('\n\n## Где искать','\n'+more+'\n\n## Где искать'));
  const plan=await group(a.store,true,opts.transport).inspect();
  assert.equal(plan.conflicts.length,2);
  const result=await cycle(a.store,opts);
  assert.deepEqual(result.status.issues,[]);
  assert.deepEqual(result.status.conflicts,[]);
  assert.deepEqual(result.status.updates,[id,'demo']);
  assert.equal(result.status.applied,4);
  assert.equal(a.store.current('demo').text,raw);
  for(const prev of [main,old]){
    const item=a.store.current(prev.item.id).item;
    assert.deepEqual(revision(item).parents,[digest(prev.item)]);
    assert.ok(fs.existsSync(path.join(a.store.state,'history',digest(prev.item)+'.json')));
    for(const f of [a,b,c]){
      const current=f.store.current(item.id);
      assert.equal(current.status,'clean');
      assert.deepEqual(current.item,item);
    }
  }
  assert.equal((await cycle(a.store,opts)).status.applied,0);
  assert.deepEqual(a.projects.selected(a.cwd).map(s=>s.name),['demo',id]);
  fs.writeFileSync(a.file,decision+' уточнено');
  assert.deepEqual(a.scan().local.updated,[id]);
  assert.equal(parse(a.store.current(id).item.body).size,2);
});
test('automatic single-file registration respects opt-in, previews, dirty buffers and concurrent writes',t=>{
  const f=fixture(t),id='demo',old=f.add(id),file=f.store.skillFile(id);
  const {discover}=require('../lib/discovery');
  const raw=f.store.current(id).text+'дополнение\n';
  fs.writeFileSync(file,raw);
  assert.deepEqual(f.scan().local.imported,[]);
  assert.deepEqual(discover(f.store).pending.map(x=>x.id),[id]);
  edit(f.store,c=>{c.adopt=true;});
  assert.deepEqual(f.scan(p=>p===file).local.imported,[]);
  const racing={...f.store,save(...args){
    fs.appendFileSync(file,'ещё одна правка\n');
    return f.store.save(...args);
  }};
  assert.equal(discover(racing,{apply:true}).issues.length,1);
  assert.deepEqual(f.store.current(id).item,old);
  assert.equal(f.store.current(id).text,raw+'ещё одна правка\n');
  assert.deepEqual(f.scan().local.imported,[id]);
  assert.deepEqual(f.scan().local.imported,[]);
});
test('unsafe and incomplete edits stay local and cannot redirect collection to a different skill',t=>{
  const f=fixture(t),old=f.add('demo'),file=f.store.skillFile('demo'),raw=f.store.current('demo').text;
  f.add('other');
  pin(f.store,f.cwd,{learn:true});edit(f.store,c=>{c.adopt=true;});
  fs.writeFileSync(f.file,decision);
  fs.writeFileSync(path.join(f.cwd,'AGENTS.md'),'Use $other');
  for(const text of [raw+'token=synthetic-value\n',raw.replace('name: demo','name: missing'),
    raw.replace('"demo"','"synthetic-value'),raw+'unexpected trailing spaces   \n']){
    fs.writeFileSync(file,text);
    const {local,map}=f.scan();
    assert.equal(local.imported.length+local.updated.length,0);
    assert.ok(local.issues.every(x=>x.id==='demo'));
    assert.ok(local.issues.length);
    assert.deepEqual(map.routes[0].missing,['demo']);
    assert.doesNotMatch(JSON.stringify(local.issues),/synthetic-value/);
    assert.deepEqual(f.store.current('demo').item,old);
    assert.equal(f.store.current('demo').text,text);
  }
  fs.writeFileSync(file,raw+'new\n');
  fs.writeFileSync(path.join(path.dirname(file),'extra.txt'),'extra');
  assert.deepEqual(f.scan().local.imported,[]);
  assert.deepEqual(f.store.current('demo').item,old);
});
test('manually changed notes must match the complete verified output of the owning folder',t=>{
  const f=fixture(t),id='harbor-notes-demo';
  f.add('demo');pin(f.store,f.cwd,{learn:true});edit(f.store,c=>{c.adopt=true;});
  fs.writeFileSync(f.file,decision);f.scan();
  const {text,item}=f.store.current(id);
  fs.writeFileSync(f.file,decision+' дополнено');
  const raw=text.replace('двух веток','двух веток дополнено').replace('Записи из','Иные записи из');
  fs.writeFileSync(f.store.skillFile(id),raw);
  const {local}=f.scan();
  assert.deepEqual(local.imported,[]);assert.deepEqual(local.updated,[]);
  assert.match(local.issues[0].reason,/PROJECT_CONTEXT/);
  assert.equal(f.store.current(id).text,raw);
  assert.deepEqual(f.store.current(id).item,item);
});
test('one problem per skill, with the originating device and a useful next action',t=>{
  const {problems,summary}=require('../lib/feedback');
  const {view}=require('../lib/view');
  const f=fixture(t);
  f.add('demo');f.add('harbor-notes-demo');
  const status={conflicts:[{id:'demo',reason:'two · edited'},{id:'harbor-notes-demo',reason:'two · edited'}]};
  const info=view(f.store,status);
  assert.equal(info.notices.length,2);
  const message=summary(info.notices,[]);
  assert.match(message,/\$demo.*two.*Синхронизировать/);
  assert.match(info.items.find(x=>x.id==='harbor-notes-demo').problem,/two.*PROJECT_CONTEXT/);
  assert.doesNotMatch(message,/edited|совпадают|SSH/);
  const local={...status,issues:[{id:'demo',reason:'Проверьте формат SKILL.md'},
    {id:'demo',reason:'Сбор решений приостановлен'}]};
  const rows=problems(local,'two',{demo:'edited','harbor-notes-demo':'edited'});
  assert.equal(rows.length,2);
  assert.match(rows[0].text,/формат/);
  assert.doesNotMatch(rows[0].text,/Синхронизировать/);
  assert.deepEqual(problems(status,'two',{}),[]);
  assert.match(summary([],[{peer:'second'}]),/second/);
  assert.match(summary([],[]),/совпадают/);
  const both=problems({conflicts:[{id:'demo',reason:'one · edited, two · missing'}]},'one',{});
  assert.match(both[0].text,/two.*отсутствует/);
  assert.doesNotMatch(both[0].text,/one|edited|missing/);
  const pending={conflicts:[{id:'demo',reason:'one · unsaved'}]};
  assert.deepEqual(problems(pending,'one',{}),[]);
  assert.match(problems(pending,'one',{demo:'unsaved'})[0].text,/редакторе/);
});
test('a successful manual sync clears stale reports without overwriting newer checks or delaying automatic runs',t=>{
  const {saveCheck,reportKey}=require('../lib/feedback');
  const {store}=fixture(t),read=()=>store.local('harbor-status');
  const initial={at:27,synced:40,conflicts:[{id:'demo',reason:'two · edited'}],issues:[{id:'demo',reason:'Review'}]};
  store.writeLocal('harbor-status',initial);
  const clean={conflicts:[],failures:[]};
  assert.ok(saveCheck(store,initial,clean));
  assert.deepEqual(read().issues,initial.issues);
  const step=read();
  assert.ok(saveCheck(store,step,clean,[]));
  assert.deepEqual(read().issues,[]);
  assert.deepEqual(read().conflicts,[]);
  assert.equal(read().at,27);assert.equal(read().synced,40);
  assert.notEqual(reportKey(step),reportKey(read()));
  assert.equal(saveCheck(store,initial,{...clean,conflicts:initial.conflicts}),false);
  const busy={...read(),lease:'another',expires:Date.now()+10000};
  store.writeLocal('harbor-status',busy);
  assert.equal(saveCheck(store,busy,clean,[]),false);
  assert.deepEqual(read(),busy);
});
test('automatic mesh has reciprocal consent, excludes unrelated destinations and never overwrites forks',async t=>{
  const a=fixture(t),b=fixture(t,'two'),c=fixture(t,'three'),calls=[];
  const opts={roots:[a.root],transport:connect({two:b,three:c},calls)};
  a.add('demo');
  a.enable();b.enable(['one','three']);
  const partial=await cycle(a.store,opts);
  assert.deepEqual(partial.status.failures.map(f=>f.peer),['three']);
  assert.equal(b.store.current('demo').status,'clean');
  assert.equal(c.store.current('demo').status,'absent');
  assert.equal(await cycle(a.store,opts),undefined);
  c.enable(['one','two']);
  b.add('demo','other');a.add('demo','local');c.add('third');
  const conflict=await cycle(a.store,{...opts,force:true});
  assert.deepEqual(conflict.status.conflicts,[{id:'demo',reason:'fork'}]);
  assert.ok(conflict.notify);
  assert.equal(a.store.current('demo').item.title,'local');
  assert.equal(b.store.current('demo').item.title,'other');
  assert.equal(c.store.current('demo').status,'absent');
  assert.equal(a.store.current('third').status,'clean');
  assert.ok(!calls.includes('excluded'));
  assert.equal((await cycle(a.store,{...opts,force:true})).notify,false);
  const link=group(a.store,true,opts.transport);
  const peek=await link.inspect();
  edit(a.store,c=>{c.auto=false;});
  await assert.rejects(link.commit(peek));
  assert.deepEqual(group(a.store).store.config().peers,['two','three']);
});
test('an offline source at minute zero, automatic catch-up at minute 15, and no duplicate at minute 30',async t=>{
  const a=fixture(t),b=fixture(t,'two'),calls=[];
  a.enable(['two']);b.enable(['one']);
  b.add('demo');
  let time=Date.now(),online=false;
  const link=connect({two:b},calls);
  const run=()=>cycle(a.store,{roots:[a.root],now:()=>time,transport:(peer,msg)=>{
    if(!online)throw Error('offline');
    return link(peer,msg);
  }});
  assert.equal((await run()).status.failures.length,1);
  time+=15*60*1000-1;online=true;
  assert.equal(await run(),undefined);assert.equal(calls.length,0);
  time++;
  const [first,other]=await Promise.all([run(),run()]);
  assert.equal(first.status.applied,1);assert.equal(other,undefined);
  assert.equal(a.store.current('demo').status,'clean');
  assert.deepEqual(a.projects.selected(a.cwd).map(s=>s.name),['demo']);
  time+=15*60*1000;
  const last=await run();
  assert.equal(last.status.applied,0);
  assert.deepEqual(last.status.failures,[]);assert.deepEqual(last.status.conflicts,[]);
});
test('only one window runs, an expired lease recovers, pending edits block import',async t=>{
  const a=fixture(t),b=fixture(t,'two');
  a.add('demo');b.add('demo','new');a.enable(['two']);
  let resume;
  const wait=new Promise(r=>{resume=r;});
  const opts={roots:[a.root],dirty:()=>true,transport:async()=>{await wait;return b.store.snapshot();}};
  const first=cycle(a.store,opts);
  assert.equal(await cycle(a.store,{...opts,force:true}),undefined);
  resume();
  assert.ok((await first).status.conflicts.length);
  assert.equal(a.store.current('demo').item.title,'demo');
  a.store.writeLocal('harbor-status',{lease:'expired',expires:1,started:0});
  assert.ok(await cycle(a.store,opts));
  edit(a.store,c=>{c.peers=['unknown'];});
  assert.throws(()=>group(a.store,true));
});
test('new SSH links carry IDs only and resolve skills on the computer running Codex',async t=>{
  const {MoveHost}=require('../../lib/moveHost');
  const {makeLink,readLink}=require('../../lib/remoteWorkspace');
  const f=fixture(t),projects=f.projects;
  f.add('demo');f.add('project-continuity');f.scan();
  const cwd=makeLink(projects,{machine:'remote',user:'tester',cwd:f.cwd,skills:['demo','../bad',f.store.skillFile('demo'),'absent']});
  assert.deepEqual(readLink(projects,cwd).skills,['demo','absent']);
  const message=await new Promise((resolve,reject)=>{
    const host=new MoveHost({projects,metadata:new Map(),fromCodex:reject});
    host.env.connect=async()=>[{environmentId:'remote'}];
    host.dispatch({method:'turn/start',params:{cwd,input:[{type:'text',text:'continue'}]}},resolve);
  });
  assert.deepEqual(message.params.input.slice(0,2).map(i=>i.path),['project-continuity','demo'].map(f.store.skillFile));
  assert.equal(message.params.environments[0].environmentId,'remote');
});
test('library references use topic hints without cross-project note injection',t=>{
  const f=fixture(t);
  for(const name of ['devsync','share-codex-skills','harbor-notes-other'])f.add(name);
  f.scan();
  assert.deepEqual(f.projects.selected(f.cwd,[{type:'text',text:'Сделай дев синк как в соседнем проекте'}]).map(s=>s.name),
    ['share-codex-skills','devsync']);
});
