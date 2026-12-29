'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {test}=require('node:test'),assert=require('node:assert/strict');
const {projectIndex,publish}=require('../lib/projectSkills');
function make(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'share-projects-'));
  t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
  const root=path.join(home,'it'),skills=path.join(home,'.agents','skills');
  const entries={},blocked={};
  const store={root:skills,state:path.join(home,'state'),config:()=>({device:'one'}),snapshot:()=>({entries,blocked})};
  function folder(name,rules){
    const p=path.join(root,name);fs.mkdirSync(p,{recursive:true});
    if(rules)fs.writeFileSync(path.join(p,'AGENTS.md'),rules);
    return p;
  }
  function skill(id,source,device='one'){
    const p=path.join(skills,id);fs.mkdirSync(p,{recursive:true});
    fs.writeFileSync(path.join(p,'SKILL.md'),'---\nname: '+id+'\n---\nprivate-test-data');
    if(source)entries[id]={id,sources:[{device,path:source}]};
    return p;
  }
  return {home,root,folder,skill,entries,blocked,store,read:()=>projectIndex(store,[root]).items};
}
test('real local rules and exact local source select different projects without peer paths',t=>{
  const f=make(t),a=f.folder('Sample','Навык sample из C:/Users/example/.agents/skills/sample/SKILL.md'),b=f.folder('demo-chat');
  f.skill('example-planner',a);f.skill('sample');f.skill('demo-chat-desktop',b);
  f.skill('foreign',b,'other');
  const items=publish(f.store,[f.root]);
  assert.deepEqual(items,[{cwd:b,id:'demo-chat-desktop'},{cwd:a,id:'sample'}]);
  assert.equal(JSON.stringify(items).includes('private-test-data'),false);
  assert.deepEqual(publish(f.store,[f.root]),items);
  assert.deepEqual(fs.readdirSync(f.store.state).sort(),['project-map.json','project-routes.json']);
  for(const name of fs.readdirSync(f.store.state)){
    const raw=fs.readFileSync(path.join(f.store.state,name),'utf8');
    assert.deepEqual(JSON.parse(raw).items,items);
    assert.ok(!raw.includes('private-test-data'));
  }
});
test('ambiguous maps, stale skills, archived and blocked entries are ignored',t=>{
  const f=make(t);
  f.folder('Ambiguous','Используй $one и $two');f.skill('one');f.skill('two');
  f.skill('demo',f.folder('archive'));f.skill('third',f.folder('Third'));f.blocked.third='edited';
  f.skill('removed',path.join(f.root,'deleted'));
  assert.deepEqual(f.read(),[]);
});
test('shared rules do not hijack the project skill, missing catalogs are valid',t=>{
  const f=make(t);
  assert.deepEqual(f.read(),[]);
  const p=f.folder('Product','Применяй $project-continuity и $share-codex-skills.');
  f.skill('share-codex-skills');f.skill('project-continuity');f.skill('product');
  assert.deepEqual(f.read(),[{cwd:p,id:'product'}]);
});
test('external folders and junctions are excluded',t=>{
  const f=make(t),outside=path.join(f.home,'outside');fs.mkdirSync(outside);
  f.folder('Valid'); f.skill('other',outside);
  fs.symlinkSync(outside,path.join(f.root,'Link'),'junction');f.skill('link');
  assert.deepEqual(f.read(),[]);
});

test('only marked DevSync checkouts use unambiguous aliases, roots and archives stay separate',t=>{
  const f=make(t);
  const a=f.folder('DevSync/Demo2','rules'),b=f.folder('DevSync/Other','rules');
  for(const p of [a,b])fs.writeFileSync(path.join(p,'HANDOFF.md'),'ok');
  f.skill('example-converter','E:\\Work\\it\\Demo2','remote');
  f.skill('one','E:\\Work\\it\\Other','remote');
  f.skill('two','D:\\it\\Other','peer');
  f.skill('archived',f.folder('Archive/sample'));
  f.skill('suite',f.folder('Tool/tests'));
  f.folder('DevSync/one');
  assert.deepEqual(f.read(),[{cwd:a,id:'example-converter'}]);
  f.blocked['example-converter']='edited';
  assert.deepEqual(f.read(),[]);
  assert.ok(require('../lib/projectSkills').defaultRoots().includes(path.resolve('D:/Work/it')));
});

test('a predecessor folder with an active studio child cannot win the parent name match',t=>{
  const f=make(t),old=f.folder('Product'),child=f.folder('Product/studio');
  fs.writeFileSync(path.join(child,'PROJECT_CONTEXT.md'),'ok');
  f.skill('product',old);
  f.entries.product.sources[0].kind='Ранняя копия';
  f.entries.product.sources.push({device:'one',path:child});
  assert.deepEqual(f.read(),[{cwd:child,id:'product'}]);
});
