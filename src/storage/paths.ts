import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function resolveDataDir(override?: string): string {
  if (override && override.trim()) return override.trim();
  const envDir = process.env.GDUT_MCP_DATA_DIR?.trim();
  if (envDir) return envDir;

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    if (localAppData) return join(localAppData, "gdut-mcp");
    return join(homedir(), "AppData", "Local", "gdut-mcp");
  }
  const xdg = process.env.XDG_CACHE_HOME?.trim();
  if (xdg) return join(xdg, "gdut-mcp");
  return join(homedir(), ".cache", "gdut-mcp");
}

export function ensurePrivateDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

export interface StoragePaths {
  dataDir: string;
  sessionFile: string;
  credentialsFile: string;
  oauthFile: string;
  cacheDir: string;
}

export function createStoragePaths(dataDirOverride?: string): StoragePaths {
  const dataDir = resolveDataDir(dataDirOverride);
  return {
    dataDir,
    sessionFile: join(dataDir, "session.json"),
    credentialsFile: join(dataDir, "credentials.json"),
    oauthFile: join(dataDir, "oauth.json"),
    cacheDir: join(dataDir, "cache"),
  };
}
