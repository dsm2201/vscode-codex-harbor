'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {catalog,directory,request}=require('../lib/catalog');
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
test('catalog requests are fixed, anonymous and bounded even without a content length',async()=>{
  const result=await request(async(url,opts)=>{
    assert.equal(url,'https://raw.githubusercontent.com/openai/plugins/main/.agents/plugins/marketplace.json');
    assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
    assert.equal(opts.body,undefined);assert.deepEqual(opts.headers,{accept:'application/json'});
    return new Response(JSON.stringify(data([entry('example')])));
  });
  assert.deepEqual(result,list);
  for(const body of ['invalid','.'.repeat(262145)])await assert.rejects(request(async()=>new Response(body)));
  await assert.rejects(request(async()=>new Response('{}',{headers:{'content-length':'9999999'}})),/недоступен/);
  await assert.rejects(request(async()=>new Response('{}',{status:503})),/недоступен/);
});
test('no startup request, one refresh at a time, fixed review link, previous list survives offline',async()=>{
  const links=[];
  const vs={workspace:{isTrusted:true},env:{openExternal:url=>links.push(url)},Uri:{parse:x=>x}};
  let resolve,calls=0;
  const c=catalog(vs,async()=>{if(++calls===1)return new Promise(r=>{resolve=r;});throw Error('offline');});
  const read=()=>c.handle({type:'catalogRead'},()=>{});
  const open=name=>c.handle({type:'catalogOpen',name,url:'https://example.invalid/'},()=>{});
  assert.deepEqual(c.state().items,[]);assert.equal(calls,0);
  await assert.rejects(open('example'));
  const pending=read();await read();assert.equal(c.state().busy,true);assert.equal(calls,1);
  resolve(list);await pending;
  await open('example');
  await assert.rejects(open('unknown'));await assert.rejects(open('../example'));
  await read();assert.equal(c.state().error,true);assert.deepEqual(c.state().items,list);
  vs.workspace.isTrusted=false;
  await assert.rejects(open('example'));await assert.rejects(read());
  assert.equal(calls,2);assert.deepEqual(links,['https://github.com/openai/plugins/tree/main/plugins/example']);
});
