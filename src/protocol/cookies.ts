export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  hostOnly: boolean;
  secure: boolean;
  httpOnly: boolean;
  expiresAt?: number;
}

function defaultPath(requestPathname: string): string {
  if (!requestPathname || !requestPathname.startsWith("/")) return "/";
  if (requestPathname === "/") return "/";
  const lastSlash = requestPathname.lastIndexOf("/");
  if (lastSlash <= 0) return "/";
  return requestPathname.slice(0, lastSlash);
}

function domainMatches(hostname: string, cookieDomain: string, hostOnly: boolean): boolean {
  const h = hostname.toLowerCase();
  const d = cookieDomain.toLowerCase().replace(/^\.+/, "");
  if (!d) return false;
  if (h === d) return true;
  if (hostOnly) return false;
  return h.endsWith(`.${d}`);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (requestPath.startsWith(cookiePath)) {
    if (cookiePath.endsWith("/")) return true;
    return requestPath[cookiePath.length] === "/";
  }
  return false;
}

function parseSetCookie(rawUrl: string, header: string, nowMs: number): StoredCookie | null {
  const parts = header.split(";").map((p) => p.trim());
  const first = parts[0];
  if (!first) return null;
  const eqIdx = first.indexOf("=");
  if (eqIdx <= 0) return null;
  const name = first.slice(0, eqIdx).trim();
  const value = first.slice(eqIdx + 1).trim();
  if (!name) return null;

  const url = new URL(rawUrl);
  let domain = url.hostname.toLowerCase();
  let hostOnly = true;
  let path = defaultPath(url.pathname);
  let secure = false;
  let httpOnly = false;
  let expiresAt: number | undefined;

  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i];
    if (!attr) continue;
    const attrEq = attr.indexOf("=");
    const attrName = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
    const attrVal = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : "";

    if (attrName === "domain" && attrVal) {
      const normalized = attrVal.toLowerCase().replace(/^\.+/, "");
      if (normalized && domainMatches(url.hostname, normalized, false)) {
        domain = normalized;
        hostOnly = false;
      } else {
        // Ignore cookies whose Domain does not match request host.
        return null;
      }
    } else if (attrName === "path" && attrVal.startsWith("/")) {
      path = attrVal;
    } else if (attrName === "secure") {
      secure = true;
    } else if (attrName === "httponly") {
      httpOnly = true;
    } else if (attrName === "max-age" && attrVal) {
      const secs = Number(attrVal);
      if (Number.isFinite(secs)) {
        expiresAt = secs <= 0 ? 0 : nowMs + secs * 1000;
      }
    } else if (attrName === "expires" && attrVal && expiresAt === undefined) {
      const ts = Date.parse(attrVal);
      if (Number.isFinite(ts)) {
        expiresAt = ts;
      }
    }
  }

  return {
    name,
    value,
    domain,
    path,
    hostOnly,
    secure,
    httpOnly,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  };
}

export class CookieJar {
  private readonly cookies = new Map<string, StoredCookie>();

  constructor(initial: StoredCookie[] = []) {
    this.restore(initial);
  }

  private keyOf(c: Pick<StoredCookie, "name" | "domain" | "path">): string {
    return `${c.domain.toLowerCase()}|${c.path}|${c.name}`;
  }

  public restore(cookies: StoredCookie[], nowMs: number = Date.now()): void {
    this.cookies.clear();
    for (const c of cookies) {
      if (c.expiresAt !== undefined && c.expiresAt <= nowMs) continue;
      this.cookies.set(this.keyOf(c), { ...c, domain: c.domain.toLowerCase().replace(/^\.+/, "") });
    }
  }

  public ingestSetCookies(rawUrl: string, headers: string[], nowMs: number = Date.now()): void {
    for (const h of headers) {
      const parsed = parseSetCookie(rawUrl, h, nowMs);
      if (!parsed) continue;
      const key = this.keyOf(parsed);
      if (parsed.expiresAt !== undefined && parsed.expiresAt <= nowMs) {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, parsed);
      }
    }
  }

  public cookieHeaderFor(rawUrl: string, nowMs: number = Date.now()): string {
    const url = new URL(rawUrl);
    const isHttps = url.protocol === "https:";
    const reqPath = url.pathname || "/";
    const matched: StoredCookie[] = [];

    for (const [key, c] of this.cookies) {
      if (c.expiresAt !== undefined && c.expiresAt <= nowMs) {
        this.cookies.delete(key);
        continue;
      }
      if (c.secure && !isHttps) continue;
      if (!domainMatches(url.hostname, c.domain, c.hostOnly)) continue;
      if (!pathMatches(reqPath, c.path)) continue;
      matched.push(c);
    }

    matched.sort((a, b) => b.path.length - a.path.length);
    return matched.map((c) => `${c.name}=${c.value}`).join("; ");
  }

  public snapshot(nowMs: number = Date.now()): StoredCookie[] {
    const out: StoredCookie[] = [];
    for (const [key, c] of this.cookies) {
      if (c.expiresAt !== undefined && c.expiresAt <= nowMs) {
        this.cookies.delete(key);
        continue;
      }
      out.push({ ...c });
    }
    return out;
  }

  public hasCookie(name: string, hostname: string): boolean {
    const targetName = name.toLowerCase();
    const targetHost = hostname.toLowerCase();
    return this.snapshot().some(
      (c) =>
        c.name.toLowerCase() === targetName &&
        domainMatches(targetHost, c.domain, c.hostOnly),
    );
  }

  public summarizeDomains(nowMs: number = Date.now()): Record<string, string[]> {
    const map: Record<string, Set<string>> = {};
    for (const c of this.snapshot(nowMs)) {
      const set = (map[c.domain] ??= new Set<string>());
      set.add(c.name);
    }
    const result: Record<string, string[]> = {};
    for (const domain of Object.keys(map).sort()) {
      result[domain] = Array.from(map[domain] ?? []).sort();
    }
    return result;
  }
}
