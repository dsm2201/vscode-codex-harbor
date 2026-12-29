const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, symlinkSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ensureWritableAuthHome } = require("../bin/auth-home");

test("ensureWritableAuthHome recreates the parent directory for a broken auth symlink", t => {
  const root = mkdtempSync(join(tmpdir(), "codex-auth-home-"));
  const brokenTargetDir = join(root, "profiles", "missing");
  const authPath = join(root, "auth.json");
  mkdirSync(join(root, "profiles"), { recursive: true });
  t.after(()=>require("node:fs").rmSync(root,{recursive:true,force:true}));
  try { symlinkSync(join(brokenTargetDir, "auth.json"), authPath); }
  catch(e){if(process.platform==="win32"&&e.code==="EPERM")return t.skip("Requires Windows symlink permission");throw e;}

  ensureWritableAuthHome(root);

  assert.equal(existsSync(brokenTargetDir), true);
});
