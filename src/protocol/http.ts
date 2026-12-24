import { GdutError } from "../errors.js";
import type { CookieJar } from "./cookies.js";
import { browserNavigationHeaders } from "./headers.js";

export const DEFAULT_MAX_HOPS = 10;
export const DEFAULT_TIMEOUT_MS = 20_000;

export interface RedirectResult {
  finalUrl: string;
  statusCode: number;
  body: string;
  headers: Headers;
  chain: string[];
  loopDetected: boolean;
}

export interface FollowOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  maxHops?: number;
  refererForHops?: string;
  upgradeHttpHosts?: ReadonlySet<string>;
  timeoutMs?: number;
}

function isRedirectStatus(code: number): boolean {
  return code === 301 || code === 302 || code === 303 || code === 307 || code === 308;
}

export function isSameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

export function computeSameSite(fromUrl: string | undefined, toUrl: string): "none" | "same-origin" | "same-site" | "cross-site" {
  if (!fromUrl) return "none";
  try {
    const f = new URL(fromUrl);
    const t = new URL(toUrl);
    if (f.origin === t.origin) return "same-origin";
    const fHost = f.hostname.toLowerCase();
    const tHost = t.hostname.toLowerCase();
    const fRoot = fHost.split(".").slice(-2).join(".");
    const tRoot = tHost.split(".").slice(-2).join(".");
    return fRoot === tRoot ? "same-site" : "cross-site";
  } catch {
    return "cross-site";
  }
}

function getSetCookiesFromResponse(response: Response): string[] {
  const hdrs = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof hdrs.getSetCookie === "function") {
    return hdrs.getSetCookie();
  }
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

export async function fetchWithCookies(
  jar: CookieJar,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  const cookieHeader = jar.cookieHeaderFor(url);
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers,
      body: init.body,
      redirect: "manual",
      signal: controller.signal,
    });
    const setCookies = getSetCookiesFromResponse(response);
    if (setCookies.length > 0) {
      jar.ingestSetCookies(url, setCookies);
    }
    return response;
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    throw new GdutError("NETWORK", `网络请求失败: ${msg}`, { detail: `${url}: ${msg}`, cause });
  } finally {
    clearTimeout(timer);
  }
}

export async function followRedirects(
  jar: CookieJar,
  initialUrl: string,
  options: FollowOptions = {},
): Promise<RedirectResult> {
  const maxHops = options.maxHops ?? DEFAULT_MAX_HOPS;
  const chain: string[] = [];
  const visited = new Set<string>();

  let currentUrl = initialUrl;
  let method = (options.method ?? "GET").toUpperCase();
  let body = options.body;
  let headers: Record<string, string> = { ...(options.headers ?? {}) };
  let lastReferer = options.refererForHops;
  let loopDetected = false;
  visited.add(`${method}:${currentUrl}`);

  for (let hop = 0; hop <= maxHops; hop++) {
    const response = await fetchWithCookies(jar, currentUrl, {
      method,
      headers,
      body,
      timeoutMs: options.timeoutMs,
    });
    chain.push(`${currentUrl}(${response.status})`);

    if (!isRedirectStatus(response.status)) {
      let text = "";
      try {
        text = await response.text();
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : String(cause);
        throw new GdutError("NETWORK", `读取响应失败: ${msg}`, { detail: currentUrl, cause });
      }
      return {
        finalUrl: currentUrl,
        statusCode: response.status,
        body: text,
        headers: response.headers,
        chain,
        loopDetected,
      };
    }

    const location = response.headers.get("location");
    // Drain body so connection returns to pool cleanly.
    await response.arrayBuffer().catch(() => undefined);

    if (!location || !location.trim()) {
      throw new GdutError("PARSE", "重定向响应缺少 Location 头", {
        detail: `${response.status} at ${currentUrl}`,
      });
    }
    if (hop >= maxHops) {
      throw new GdutError("TOO_MANY_REDIRECTS", `重定向次数超过上限 (${maxHops})`, {
        detail: [...chain, location].join(" -> "),
      });
    }

    let nextUrlObj: URL;
    try {
      nextUrlObj = new URL(location, currentUrl);
    } catch (cause) {
      throw new GdutError("PARSE", `无法解析重定向地址: ${location}`, { cause });
    }

    if (
      options.upgradeHttpHosts &&
      nextUrlObj.protocol === "http:" &&
      options.upgradeHttpHosts.has(nextUrlObj.hostname.toLowerCase())
    ) {
      nextUrlObj.protocol = "https:";
    }

    const nextUrl = nextUrlObj.toString();
    const visitKey = `${method}:${nextUrl}`;
    if (visited.has(visitKey)) {
      loopDetected = true;
      const finalResp = await fetchWithCookies(jar, nextUrl, {
        method: "GET",
        headers: browserNavigationHeaders(lastReferer, computeSameSite(currentUrl, nextUrl)),
        timeoutMs: options.timeoutMs,
      });
      const text = await finalResp.text().catch(() => "");
      chain.push(`${nextUrl}(${finalResp.status},loop-stop)`);
      return {
        finalUrl: nextUrl,
        statusCode: finalResp.status,
        body: text,
        headers: finalResp.headers,
        chain,
        loopDetected,
      };
    }
    visited.add(visitKey);

    const sameOrigin = isSameOrigin(currentUrl, nextUrl);
    if (response.status === 301 || response.status === 302 || response.status === 303) {
      method = "GET";
      body = undefined;
    }

    const nextHeaders = browserNavigationHeaders(
      lastReferer ?? currentUrl,
      computeSameSite(currentUrl, nextUrl),
    );
    if (sameOrigin && (response.status === 307 || response.status === 308)) {
      if (headers["Content-Type"]) {
        nextHeaders["Content-Type"] = headers["Content-Type"];
      }
      if (headers.Origin) {
        nextHeaders.Origin = headers.Origin;
      }
    }
    lastReferer = currentUrl;
    currentUrl = nextUrl;
    headers = nextHeaders;
  }

  throw new GdutError("TOO_MANY_REDIRECTS", `重定向次数超过上限 (${maxHops})`, {
    detail: chain.join(" -> "),
  });
}

export function looksLikeHtml(body: string): boolean {
  const head = body.trimStart().slice(0, 200).toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.includes("<body") || head.includes("<title");
}

export function snippet(text: string, maxLen = 200): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > maxLen ? `${compact.slice(0, maxLen)}…` : compact;
}

const SERVER_ERROR_MARKERS = [
  "系统维护",
  "维护中",
  "Apache Tomcat",
  "Exception Report",
  "Struts Problem Report",
  "502 Bad Gateway",
  "503 Service",
  "504 Gateway",
  "500 Internal Server",
  "HTTP Status 5",
  "HTTP Status 404",
  "系统繁忙",
  "服务暂不可用",
  "服务器内部错误",
];

export const HtmlResponseClassifier = {
  isLoginPage(html: string): boolean {
    if (!html.trim()) return false;
    return (
      html.includes("pwdFromId") ||
      html.includes("pwdEncryptSalt") ||
      html.toLowerCase().includes("/login/openid") ||
      html.includes('id="login_form"') ||
      html.includes("/styles/css/newlogin.css") ||
      (html.includes('ms-controller="login"') && html.includes('name="account"'))
    );
  },

  isAccessDeniedPage(html: string): boolean {
    return looksLikeHtml(html) && html.includes("非法访问") && html.includes("你没有该权限");
  },

  isServerErrorPage(html: string): boolean {
    if (!looksLikeHtml(html)) return false;
    const lower = html.toLowerCase();
    return SERVER_ERROR_MARKERS.some((m) => lower.includes(m.toLowerCase()));
  },

  extractTitle(html: string): string | undefined {
    const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const cleaned = m?.[1]?.replace(/\s+/g, " ").trim();
    return cleaned && cleaned.length <= 60 ? cleaned : undefined;
  },

  classifyUnexpectedHtml(html: string, what: string): GdutError {
    if (this.isLoginPage(html)) {
      return new GdutError("SESSION_EXPIRED", `请求${what}时会话已过期，需要重新登录`, {
        detail: snippet(html, 200),
      });
    }
    if (this.isAccessDeniedPage(html)) {
      return new GdutError("ACCESS_DENIED", `教务系统提示「非法访问/无权限」(${what})`, {
        detail: snippet(html, 200),
      });
    }
    if (this.isServerErrorPage(html)) {
      const title = this.extractTitle(html);
      return new GdutError(
        "SERVER_ERROR",
        title ? `学校服务器暂时故障（${title}）` : "学校服务器暂时故障",
        { detail: snippet(html, 250) },
      );
    }
    return new GdutError("PARSE", `请求${what}收到未识别的 HTML 页面`, {
      detail: snippet(html, 250),
    });
  },
};

export function requireJsonObject(body: string, what: string): Record<string, unknown> {
  if (looksLikeHtml(body)) {
    throw HtmlResponseClassifier.classifyUnexpectedHtml(body, what);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (cause) {
    throw new GdutError("PARSE", `解析${what} JSON 失败`, {
      detail: snippet(body, 250),
      cause,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GdutError("PARSE", `${what}返回了非对象 JSON`, {
      detail: snippet(body, 250),
    });
  }
  return parsed as Record<string, unknown>;
}

export function strField(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (v === null || v === undefined) return "";
  return String(v);
}

export function intField(obj: Record<string, unknown>, key: string): number | null {
  const v = obj[key];
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number.parseInt(String(v).trim(), 10);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function rowsOf(obj: Record<string, unknown>): Record<string, unknown>[] {
  const r = obj.rows;
  if (!Array.isArray(r)) return [];
  return r.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object" && !Array.isArray(x)));
}

export function totalOf(obj: Record<string, unknown>): number {
  return intField(obj, "total") ?? -1;
}
