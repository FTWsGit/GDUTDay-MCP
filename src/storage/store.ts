import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Campus } from "../domain/models.js";
import type { StoredCookie } from "../protocol/cookies.js";
import type { UserType } from "../protocol/auth.js";
import { isDateInRoomUsageCacheWindow } from "./cache-policy.js";
import { ensurePrivateDir, type StoragePaths } from "./paths.js";

function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  ensurePrivateDir(dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data), { encoding: "utf8", mode });
  renameSync(tmpPath, filePath);
}

function readJsonOrNull<T>(filePath: string): T | null {
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

export interface PersistedSession {
  studentId: string;
  userType: UserType;
  campus?: Campus;
  cookies: StoredCookie[];
  updatedAt: string;
}

export interface PersistedCredentials {
  studentId: string;
  password: string;
  campus?: Campus;
}

interface CacheEnvelope<T> {
  cachedAt: number;
  ttlMs: number;
  data: T;
}

export class SessionStore {
  constructor(private readonly paths: StoragePaths) {}

  public load(): PersistedSession | null {
    return readJsonOrNull<PersistedSession>(this.paths.sessionFile);
  }

  public save(session: PersistedSession): void {
    atomicWriteJson(this.paths.sessionFile, session, 0o600);
  }

  public clear(): void {
    rmSync(this.paths.sessionFile, { force: true });
  }
}

export class CredentialStore {
  constructor(private readonly paths: StoragePaths) {}

  public load(): PersistedCredentials | null {
    return readJsonOrNull<PersistedCredentials>(this.paths.credentialsFile);
  }

  public save(creds: PersistedCredentials): void {
    atomicWriteJson(this.paths.credentialsFile, creds, 0o600);
  }

  public clear(): void {
    rmSync(this.paths.credentialsFile, { force: true });
  }
}

function sanitizeKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, "_");
}

const ROOM_USAGE_FILE_RE = /^room-usage-.+-(\d{4}-\d{2}-\d{2})\.json$/;

export class JsonCacheStore {
  constructor(private readonly paths: StoragePaths) {}

  private fileOf(key: string): string {
    return join(this.paths.cacheDir, `${sanitizeKey(key)}.json`);
  }

  public get<T>(key: string, nowMs: number = Date.now()): { data: T; cachedAt: number } | null {
    const file = this.fileOf(key);
    const env = readJsonOrNull<CacheEnvelope<T>>(file);
    if (!env || typeof env.cachedAt !== "number" || typeof env.ttlMs !== "number") {
      return null;
    }
    if (nowMs - env.cachedAt > env.ttlMs) {
      rmSync(file, { force: true });
      return null;
    }
    return { data: env.data, cachedAt: env.cachedAt };
  }

  public set<T>(key: string, data: T, ttlMs: number, nowMs: number = Date.now()): void {
    const env: CacheEnvelope<T> = { cachedAt: nowMs, ttlMs, data };
    atomicWriteJson(this.fileOf(key), env, 0o600);
  }

  public pruneRoomUsage(today: string, nowMs: number = Date.now()): number {
    if (!existsSync(this.paths.cacheDir)) return 0;
    let removed = 0;
    for (const fileName of readdirSync(this.paths.cacheDir)) {
      const m = ROOM_USAGE_FILE_RE.exec(fileName);
      if (!m) continue;
      const date = m[1]!;
      const fullPath = join(this.paths.cacheDir, fileName);
      if (!isDateInRoomUsageCacheWindow(date, today)) {
        rmSync(fullPath, { force: true });
        removed++;
        continue;
      }
      const env = readJsonOrNull<CacheEnvelope<unknown>>(fullPath);
      if (!env || nowMs - env.cachedAt > env.ttlMs) {
        rmSync(fullPath, { force: true });
        removed++;
      }
    }
    return removed;
  }

  public countEntries(): number {
    if (!existsSync(this.paths.cacheDir)) return 0;
    return readdirSync(this.paths.cacheDir).filter((f) => f.endsWith(".json")).length;
  }

  public clearAll(): void {
    rmSync(this.paths.cacheDir, { recursive: true, force: true });
  }
}
