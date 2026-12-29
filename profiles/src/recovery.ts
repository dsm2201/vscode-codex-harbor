import type { AccountProfile } from "./accountStore";
import type { LauncherState } from "./switchState";
import { realpath } from "node:fs/promises";
import { join } from "node:path";

export interface Recovery {
  source: AccountProfile;
  target: AccountProfile;
  runtimeId: string;
  incident?: number;
}

// The ID of an open editor, a cached quota and the SSH preference cannot identify
// this window's backend. Only accept the owned launcher's local runtime.
export function recoveryPair(accounts: AccountProfile[], launcher: LauncherState | undefined,
  selected: string | undefined, switching: boolean, now = Date.now(), roles = {source:"Primary", target:"Backup"}): Recovery | undefined {
  if (!launcher?.runtimeId || launcher.phase !== "idle" || launcher.activeTurns !== false || switching) return;
  const fault = launcher.authFailure;
  if (fault && (!["login", "expired", "revoked"].includes(fault.issue) || !Number.isFinite(fault.at)
    || fault.at < (launcher.startedAt ?? 0) || fault.at > now || (launcher.accountId && fault.accountId !== launcher.accountId))) return;
  const id = launcher.accountId || fault?.accountId;
  if (!id || (selected && id !== selected)) return;
  const ready = accounts.filter(a => a.enabled && a.importStatus !== "needsLogin");
  const source = ready.find(a => a.id === id);
  const targets = ready.filter(a => a.name.trim().toLowerCase() === roles.target.trim().toLowerCase());
  if (!source || !roles.source.trim() || !roles.target.trim() || source.name.trim().toLowerCase() !== roles.source.trim().toLowerCase() || targets.length !== 1) return;
  const target = targets[0];
  if (!target.id || target.id === id || !target.email?.trim() || accounts.filter(a => a.id === id || a.id === target.id).length !== 2
    || source.email?.trim().toLowerCase() === target.email.trim().toLowerCase()) return;
  return { source, target, runtimeId: launcher.runtimeId, incident: fault?.at };
}

export function unchanged(a: Recovery, b?: Recovery): boolean {
  const same = (x: AccountProfile, y: AccountProfile) =>
    x.id === y.id && x.name === y.name && x.email === y.email && x.codexHome === y.codexHome;
  return !!b && a.runtimeId === b.runtimeId && a.incident === b.incident && same(a.source, b.source) && same(a.target, b.target);
}

export async function sharedHistory(pair: Recovery, sharedHome: string): Promise<boolean> {
  try {
    const [a, b, common] = await Promise.all([pair.source.codexHome, pair.target.codexHome, sharedHome]
      .map(home => realpath(join(home, "sessions"))));
    return a === common && b === common;
  } catch { return false; }
}
