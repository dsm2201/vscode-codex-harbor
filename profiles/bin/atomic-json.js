"use strict";
const fs = require("node:fs");
const { dirname } = require("node:path");
const { randomUUID } = require("node:crypto");

// Keep the previous status file valid while a Windows reader holds it open.
// Only retry publication of the same bytes, never the account operation.
function writeJsonAtomicSync(file, value) {
  const temp = file + "." + randomUUID() + ".tmp";
  fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const text = JSON.stringify(value, null, 2);
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temp, file); return; }
      catch (err) {
        if (process.platform !== "win32" || attempt >= 5 ||
            !["EPERM", "EACCES", "EBUSY"].includes(err.code)) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * (2 ** attempt));
      }
    }
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}
module.exports = { writeJsonAtomicSync };
