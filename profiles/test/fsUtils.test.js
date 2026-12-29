"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs").promises,path=require("node:path"),os=require("node:os");
const {writeJsonAtomic}=require("../dist/fsUtils");
test("a transient Windows file lock never removes the last switch request",{skip:process.platform!=="win32"},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"switch-atomic-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"request.json"),rename=fs.rename;
  await writeJsonAtomic(file,"prior");
  let calls=0;
  t.mock.method(fs,"rename",async (src,dest)=>{
    assert.equal(JSON.parse(await fs.readFile(file,"utf8")),"prior");
    if(++calls<=2)throw Object.assign(Error("busy"),{code:"EPERM"});
    return rename(src,dest);
  });
  await writeJsonAtomic(file,"next");
  assert.equal(calls,3);
  assert.equal(JSON.parse(await fs.readFile(file,"utf8")),"next");
  assert.deepEqual(await fs.readdir(dir),["request.json"]);
});
test("a permanent failure is bounded and keeps the previous registry",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"registry-atomic-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"registry.json");
  await writeJsonAtomic(file,"prior");
  const spy=t.mock.method(fs,"rename",async()=>{throw Object.assign(Error("locked"),{code:"EBUSY"});});
  await assert.rejects(writeJsonAtomic(file,"next"),/locked/);
  assert.equal(spy.mock.callCount(),process.platform==="win32"?6:1);
  assert.equal(JSON.parse(await fs.readFile(file,"utf8")),"prior");
  assert.deepEqual(await fs.readdir(dir),["registry.json"]);
});
