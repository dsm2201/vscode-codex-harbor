const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

async function readNativeRegistry(directory, { waitMs = 0, pollMs = 50 } = {}) {
  const file = join(directory, "accounts.json");
  const deadline = performance.now() + waitMs;
  // On cold start, the official extension may start its app-server before the
  // Profiles extension has published the current bundled executable path.
  while (true) {
    let registry;
    try { registry = JSON.parse(readFileSync(file, "utf8")); } catch { /* Fall back to the normal Codex profile. */ }
    if (registry && typeof registry === "object") {
      if (typeof registry.cliFallback !== "string" || existsSync(registry.cliFallback)) return registry;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return registry && typeof registry === "object" ? registry : {};
    await delay(Math.min(pollMs, remaining));
  }
}

// Publish from the extension's early activation. Leave time for the backend
// handshake inside Handoff's 9s initialize deadline on slow Windows startups.
// A window with no preference returns undefined. No reply is distinct (null).
async function readHostSelection(directory, owner, waitMs = 6500) {
  const file = join(directory, "host-selection.json");
  const deadline = performance.now() + waitMs;
  do {
    try {
      const selection = JSON.parse(readFileSync(file, "utf8"));
      if (selection.hostPid === owner.hostPid && Number.isFinite(selection.writtenAt)
        && selection.writtenAt >= (owner.hostStartedAt ?? Date.now() - 15000)
        && selection.writtenAt <= Date.now()
        && (selection.accountId === undefined || (typeof selection.accountId === "string" && selection.accountId.trim())))
        return selection.accountId;
    } catch { /* The extension host may still be activating. */ }
    const remaining = deadline - performance.now();
    if (remaining <= 0) return null;
    await delay(Math.min(50, remaining));
  } while (true);
}

module.exports = { readNativeRegistry, readHostSelection };
