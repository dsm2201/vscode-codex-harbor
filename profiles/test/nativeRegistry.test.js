const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { readNativeRegistry, readHostSelection } = require("../bin/native-registry");

test("missing, stale and malformed host replies differ from an explicit empty preference", async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"profile-wait-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"host-selection.json");
  const owner={hostPid:process.pid,hostStartedAt:Date.now()-4000};
  assert.equal(await readHostSelection(dir,owner,0),null);
  for(const extra of [{writtenAt:owner.hostStartedAt-1},{hostPid:process.pid+1},{accountId:null},{accountId:3},{accountId:" "}]){
    await fs.writeFile(file,JSON.stringify({hostPid:process.pid,writtenAt:Date.now(),...extra}));
    assert.equal(await readHostSelection(dir,owner,0),null);
  }
  await fs.writeFile(file,JSON.stringify({hostPid:process.pid,writtenAt:Date.now()}));
  assert.equal(await readHostSelection(dir,owner,0),undefined);
  assert.ok(require("../../package.json").activationEvents.includes("*"));
});

test("cold start waits for a replacement bundled CLI when the old installation is gone", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "codex-registry-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "accounts.json");
  const old = { cliFallback: path.join(root, "old", "codex.exe"), accounts: [{ id: "synthetic" }] };
  await fs.writeFile(file, JSON.stringify(old));
  const reading = readNativeRegistry(root, { waitMs: 1000, pollMs: 5 });
  const next = { ...old, cliFallback: path.join(root, "codex.exe") };
  await fs.writeFile(next.cliFallback, "");
  const staging = path.join(root, "pending.json");
  await fs.writeFile(staging, JSON.stringify(next));
  for(let n=0;;n++){
    try{await fs.rename(staging,file);break;}
    catch(e){if(n>=30||!["EBUSY","EPERM"].includes(e.code))throw e;await new Promise(r=>setTimeout(r,10));}
  }
  assert.deepEqual(await reading, next);

  await fs.writeFile(file, JSON.stringify(old));
  assert.deepEqual(await readNativeRegistry(root, { waitMs: 20, pollMs: 5 }), old);
  await fs.writeFile(file, JSON.stringify({ cliFallback: null }));
  assert.deepEqual(await readNativeRegistry(root), { cliFallback: null });
});
