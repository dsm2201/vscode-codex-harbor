'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const fs=require('node:fs');
const {exchange,runNode}=require('../lib/transport');
const {view}=require('../lib/view');
const {createStore}=require('../lib/store');
const {workerSource}=require('../lib/mesh');
const path=require('node:path');
test('file transport preserves non-ASCII and completes large transfers, including on Windows',async()=>{
  const text='Готово '.repeat(35000);
  const out=await exchange(process.execPath,['-'],'process.stdout.write('+JSON.stringify(text)+')','test',10000);
  assert.equal(out,text);
  assert.throws(()=>runNode('-invalid','text'));
});
test('failed process is reported without forwarding arbitrary error messages',async()=>{
  await assert.rejects(exchange(process.execPath,['-'],'console.error("private detail");process.exit(1)','peer',4000),/Ошибка SSH или Node.js на peer/);
});
test('new node joins group, keeps its own config and displays separate cache state',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'share-codex-test-'));
  t.after(()=>{if(path.dirname(dir)===path.resolve(os.tmpdir()) && path.basename(dir).startsWith('share-codex-test-'))fs.rmSync(dir,{recursive:true,force:true});});
  const store=createStore(dir);
  const apply=async group=>{
    const packet=workerSource({method:'apply',peer:'peer',group,changes:[]});
    const js="process.env.HOME=process.env.USERPROFILE="+JSON.stringify(dir)+";\n"+packet;
    const r=JSON.parse(await exchange(process.execPath,['-'],js,'peer',10000));
    assert.equal(r.value.snap.device,'peer');
  };
  await apply(['laptop','desktop','work']);
  assert.deepEqual(store.config().peers,['laptop','desktop','work']);
  await apply(['different']);
  assert.deepEqual(store.config().peers,['laptop','desktop','work']);
  store.remember([{device:'work',versions:{},at:new Date().toISOString()}]);
  assert.deepEqual(view(store).machines.map(m=>m.status),['here','unknown','unknown','cached']);
  assert.equal(view(store,{failures:[{peer:'work',error:'offline'}]}).machines.at(-1).status,'failed');
});
