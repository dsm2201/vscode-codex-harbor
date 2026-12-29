'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {repository,directory,indexTree}=require('../lib/catalog');
const {createHash}=require('node:crypto');
const entry=name=>({name,category:'Developer Tools',source:{source:'local',path:'./plugins/'+name},policy:{installation:'AVAILABLE'}});
const data=plugins=>({name:'openai-curated',plugins});
const list=[{name:'example',category:'Разработка'}];
test('only Codex entries in the official tree are offered, remote metadata never becomes executable',()=>{
  const noisy={...entry('example'),description:'private sample',interface:{displayName:'<b>junk</b>'}};
  assert.deepEqual(directory(data([noisy,noisy,null,entry('../outside'),entry('wrong/name'),entry('bad?'),entry('bad#'),
    {...entry('foreign'),source:{source:'url',url:'https://example.invalid/'}},
    {...entry('pointer'),source:{source:'local',path:'./plugins/different'}},
    {...entry('disabled'),policy:{installation:'DISABLED'}},
    {...entry('other'),policy:{installation:'AVAILABLE',products:['CHATGPT']}}])),list);
  assert.throws(()=>directory({name:'wrong',plugins:[entry('example')]}));
  assert.throws(()=>directory(data([])));
  assert.throws(()=>directory(data(Array(1001).fill(noisy))));
});
const sha='a'.repeat(40),root='b'.repeat(40),folder='c'.repeat(40);
const dir='plugins/example/skills/sample',main={type:'tree',mode:'040000',path:dir,sha:folder};
function file(path,text){
  const size=Buffer.byteLength(text);
  return {path,type:'blob',mode:'100644',size,sha:createHash('sha1').update('blob '+size+'\0'+text).digest('hex')};
}
function fake(){
  const raw='https://raw.githubusercontent.com/openai/plugins/'+sha+'/';
  const api='https://api.github.com/repos/openai/plugins/';
  const manifest='.agents/plugins/marketplace.json',body='тест',market=JSON.stringify(data([entry('example')]));
  const subtree=[file('SKILL.md',body)];
  const full=[main,file(manifest,market),file(dir+'/SKILL.md',body)];
  const routes=new Map([
    [api+'commits/main?per_page=1',{sha,commit:{tree:{sha:root}}}],
    [api+'git/trees/'+root+'?recursive=1',{sha:root,truncated:false,tree:full}],
    [raw+manifest,market],
    [api+'git/trees/'+folder+'?recursive=1',{sha:folder,truncated:false,tree:subtree}],
    [raw+dir+'/SKILL.md',body],
    [api+'compare/'+root+'...'+sha+'?per_page=1',{status:'ahead',base_commit:{sha:root},merge_base_commit:{sha:root}}]
  ]);
  let calls=0;
  const repo=repository(async (url,opts)=>{
    calls++;
    assert.ok(routes.has(url));
    assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
    assert.equal(opts.body,undefined);assert.deepEqual(opts.headers,{accept:'*/*'});
    const item=routes.get(url);
    return new Response(typeof item==='string'?item:JSON.stringify(item));
  });
  return {raw,api,repo,routes,subtree,calls:()=>calls};
}
test('fixed anonymous catalog requests pin both metadata and files and verify exact UTF-8 bytes',async()=>{
  const f=fake(),c=await f.repo.list();
  assert.equal(f.calls(),3);
  assert.deepEqual(c.items,list);assert.equal(c.skills.length,1);
  assert.deepEqual(await f.repo.download(c.sha,c.skills[0]),[{name:'SKILL.md',text:'тест'}]);
  assert.ok(await f.repo.follows(root,sha));
  f.routes.set(f.raw+dir+'/SKILL.md','тест'.toUpperCase());
  await assert.rejects(f.repo.download(c.sha,c.skills[0]),/GitHub/);
  const old=f.calls();
  await assert.rejects(f.repo.download('main',c.skills[0]));
  await assert.rejects(f.repo.download(c.sha,{...c.skills[0],plugin:'../wrong'}));
  assert.equal(f.calls(),old);
});
test('only transport errors, timeouts, rate limits and temporary server failures request an early retry',async()=>{
  const interrupted=new ReadableStream({start(controller){controller.error(new TypeError('stream closed'));}});
  const fetchers=[
    async()=>{throw new DOMException('timeout','TimeoutError');},
    async()=>new Response(interrupted),
    ...[403,408,429,500,503].map(status=>async()=>new Response('',{status}))
  ];
  for(const request of fetchers)await assert.rejects(repository(request).list(),{code:'catalogNetwork'});
  for(const response of [new Response('',{status:404}),new Response('invalid'),new Response('x'.repeat(8388609))]){
    await assert.rejects(repository(async()=>response).list(),e=>e.code!=='catalogNetwork');
  }
});
test('reject incomplete trees, edited manifests, large streams without a content length, and errors',async()=>{
  const f=fake();
  f.routes.set(f.raw+'.agents/plugins/marketplace.json','{}');
  await assert.rejects(f.repo.list(),/GitHub/);
  f.routes.get(f.api+'git/trees/'+root+'?recursive=1').truncated=true;
  await assert.rejects(f.repo.list(),/неполный/);
  for(const body of ['invalid','.'.repeat(8388609)])await assert.rejects(repository(async()=>new Response(body)).list());
  await assert.rejects(repository(async()=>new Response('{}',{headers:{'content-length':'99999999'}})).list());
  await assert.rejects(repository(async()=>new Response('{}',{status:503})).list());
  await assert.rejects(repository(async()=>new Response('',{status:301})).list());
});
test('a symlink, executable, unsupported resource, duplicate, hidden path or oversized file blocks the whole folder',async()=>{
  const sample=file(dir+'/SKILL.md','sample');
  for(const extra of [sample,{...sample,mode:'120000'},{...sample,mode:'100755'},
    file(dir+'/references/../../escape.md','x'),file(dir+'/agents/.env','x'),
    file(dir+'/scripts/demo.js','test'),file(dir+'/references/huge.txt','.'.repeat(196608))]){
    const files=[main,sample,extra];
    assert.equal(indexTree(list,files)[0].unsupported,true);
  }
  assert.equal(indexTree(list,[main,{...sample,mode:'120000'}])[0].unsupported,true);
  const f=fake(),c=await f.repo.list();
  f.subtree[0].mode='120000';
  await assert.rejects(f.repo.download(c.sha,c.skills[0]),/Ссылка/);
  assert.equal(f.calls(),4);
});
