const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeJsonAtomicSync } = require("../bin/atomic-json");

test("Windows readers cannot turn a completed switch into a failed result", {skip: process.platform !== "win32"}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-publication-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, "switch-result.json");
  writeJsonAtomicSync(file, {id:1});
  const rename = fs.renameSync;
  let count = 0;
  t.mock.method(fs, "renameSync", (from, to) => {
    count++;
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).id, 1);
    if (count < 3) throw Object.assign(new Error("reader"), {code:"EPERM"});
    rename(from, to);
  });
  writeJsonAtomicSync(file, {id:2, success:true});
  assert.equal(count, 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {id:2, success:true});
  assert.deepEqual(fs.readdirSync(dir), ["switch-result.json"]);
});
test("failed publication preserves the previous result and cleans the temporary file", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-publication-"));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, "result.json");
  writeJsonAtomicSync(file, {id:1});
  t.mock.method(fs, "renameSync", () => { throw Object.assign(new Error("disk"), {code:"EIO"}); });
  assert.throws(() => writeJsonAtomicSync(file, {id:2}), /disk/);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).id, 1);
  assert.deepEqual(fs.readdirSync(dir), ["result.json"]);
});
