import * as path from "node:path";
import { promises as fs } from "node:fs";

export async function writeJsonAtomic(filePath: string, value: unknown, mode = 0o600): Promise<void> {
  await writeFileAtomic(filePath, JSON.stringify(value, null, 2), mode);
}

export async function writeFileAtomic(filePath: string, content: string | Buffer, mode = 0o600): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  const temporaryFile = await fs.open(tempPath, "wx", mode);
  try {
    try { await temporaryFile.writeFile(content); }
    finally { await temporaryFile.close(); }
    // A Windows reader can briefly block replacement. Keep the existing file intact.
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(tempPath, filePath); break; }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== "win32" || attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(code || "")) throw error;
        await new Promise(resolve => setTimeout(resolve, 10 * (2 ** attempt)));
      }
    }
    await fs.chmod(filePath, mode).catch(() => undefined);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
}
