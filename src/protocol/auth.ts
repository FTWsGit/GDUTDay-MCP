import * as cheerio from "cheerio";
import { GdutError } from "../errors.js";
import { CookieJar, type StoredCookie } from "./cookies.js";
import { encryptPassword, isValidSalt } from "./crypto.js";
import { PRODUCTION_HOSTS, type GdutHosts } from "./endpoints.js";
import { FormFields } from "./form.js";
import { browserNavigationHeaders, browserXhrHeaders, originOf } from "./headers.js";
import { fetchWithCookies, followRedirects, HtmlResponseClassifier, snippet } from "./http.js";

export type UserType = "UNDERGRADUATE" | "GRADUATE" | "TEACHER" | "UNKNOWN";

export function userTypeFromStudentId(studentId: string): UserType {
  const first = studentId.trim()[0];
  if (first === "3") return "UNDERGRADUATE";
  if (first === "2") return "GRADUATE";
  if (first === "0") return "TEACHER";
  return "UNKNOWN";
}

export interface AuthFormField {
  name: string;
  value: string;
}

export interface AuthLoginForm {
  action: string;
  hiddenFields: AuthFormField[];
  salt: string | null;
  execution: string | null;
  service: string | null;
  captchaSwitch: string | null;
  badCredentialsCount: number | null;
  pageUrl: string;
  submitUrl(): string;
  hasUsableSalt(): boolean;
}

export interface GdutSession {
  studentId: string;
  userType: UserType;
  cookies: StoredCookie[];
  updatedAt: string;
}

const FORM_ID = "pwdFromId";
const SALT_ID = "pwdEncryptSalt";

function readJsRhs(text: string, from: number): string | null {
  let i = from;
  while (i < text.length && /\s/.test(text[i] ?? "")) i++;
  if (i >= text.length) return null;
  const start = i;
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  while (i < text.length) {
    const c = text[i] ?? "";
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === quote) {
        quote = null;
      }
    } else if (c === "\"" || c === "'") {
      quote = c;
    } else if (c === "[" || c === "{" || c === "(") {
      depth++;
    } else if (c === "]" || c === "}" || c === ")") {
      depth--;
    } else if (c === ";" && depth <= 0) {
      return text.slice(start, i).trim();
    } else if (c === "\n" && depth <= 0) {
      const piece = text.slice(start, i).trim();
      if (piece) return piece;
    }
    i++;
  }
  const rest = text.slice(start).trim();
  return rest || null;
}

function unescapeJsString(s: string): string {
  if (!s.includes("\\")) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i] ?? "";
    if (c !== "\\" || i + 1 >= s.length) {
      out += c;
      continue;
    }
    const next = s[i + 1] ?? "";
    if (next === "n") out += "\n";
    else if (next === "t") out += "\t";
    else if (next === "r") out += "\r";
    else if (next === "b") out += "\b";
    else if (next === "u" && i + 6 <= s.length) {
      const hex = s.slice(i + 2, i + 6);
      const code = Number.parseInt(hex, 16);
      if (Number.isFinite(code)) {
        out += String.fromCharCode(code);
        i += 4;
      } else {
        out += next;
      }
    } else {
      out += next; // Handles \/ -> /, \" -> ", \\ -> \
    }
    i++;
  }
  return out;
}

function decodeJsLiteral(raw: string): string | null {
  const v = raw.trim();
  if (!v || v === "null" || v === "undefined") return null;

  if (v.startsWith("[")) {
    try {
      const parsed = JSON.parse(v);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "string") {
        return parsed[0];
      }
    } catch {
      const stripped = v.slice(1, -1).trim().replace(/^["']|["']$/g, "").replace(/\\\//g, "/");
      return stripped || null;
    }
    return null;
  }
  if (v.startsWith("{")) return v;
  if (v.length >= 2 && ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("'") && v.endsWith("'")))) {
    return unescapeJsString(v.slice(1, -1));
  }
  return v;
}

export function extractInlineVar(html: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:var|let|const)\\s+${escaped}\\s*=\\s*`);
  const match = re.exec(html);
  if (!match) return null;
  const rhs = readJsRhs(html, match.index + match[0].length);
  return rhs ? decodeJsLiteral(rhs) : null;
}

export function looksLikeLoginPage(html: string): boolean {
  if (!html.trim()) return false;
  if (!html.includes(FORM_ID) && !html.includes(SALT_ID)) return false;
  const $ = cheerio.load(html);
  return $(`#${FORM_ID}`).length > 0 || $(`#${SALT_ID}`).length > 0;
}

export function extractLoginError(html: string): string | null {
  if (!looksLikeLoginPage(html)) return null;
  const $ = cheerio.load(html);
  const selectors = [
    "#showErrorTip",
    "#formErrorTip .form-error",
    ".form-error",
    "#showWarnTip",
    "#error",
    "#msg.errors",
    ".errors",
  ];
  for (const sel of selectors) {
    const texts = $(sel)
      .toArray()
      .map((el) => $(el).text().trim())
      .filter((t) => t.length > 0 && t.length <= 200);
    if (texts[0]) return texts[0];
  }
  return null;
}

export function parseLoginPage(html: string, pageUrl: string): AuthLoginForm {
  const $ = cheerio.load(html);
  const form = $(`#${FORM_ID}`).first();
  if (form.length === 0) {
    throw new GdutError("PARSE", `统一认证登录页未找到 #${FORM_ID}`, {
      detail: `url=${pageUrl} title='${$("title").text().trim()}' ${snippet(html, 250)}`,
    });
  }

  const hiddenFields: AuthFormField[] = [];
  form.find("input[type=hidden]").each((_, el) => {
    const node = $(el);
    hiddenFields.push({
      name: node.attr("name") ?? "",
      value: node.attr("value") ?? "",
    });
  });

  const saltAttr = form.find(`#${SALT_ID}`).first().attr("value")?.trim();
  const salt = saltAttr || hiddenFields.find((f) => f.name === SALT_ID)?.value || null;
  const action = form.attr("action")?.trim() || "/authserver/login";
  const service = extractInlineVar(html, "service");
  const badRaw = extractInlineVar(html, "_badCredentialsCount");
  const badNum = badRaw !== null ? Number.parseInt(badRaw, 10) : Number.NaN;

  return {
    action,
    hiddenFields,
    salt,
    execution: hiddenFields.find((f) => f.name === "execution")?.value ?? null,
    service,
    captchaSwitch: extractInlineVar(html, "captchaSwitch"),
    badCredentialsCount: Number.isFinite(badNum) ? badNum : null,
    pageUrl,
    hasUsableSalt(): boolean {
      return isValidSalt(salt);
    },
    submitUrl(): string {
      const target = new URL(action, pageUrl);
      if (service && service.trim()) {
        target.searchParams.set("service", service.trim());
      }
      return target.toString();
    },
  };
}

const STUDENT_ID_REGEX = /<option\s+value\s*=\s*['"]?(\d{6,})['"]?\s+selected/i;

export class AuthServerClient {
  constructor(private readonly hosts: GdutHosts = PRODUCTION_HOSTS) {}

  public async login(studentId: string, password: string): Promise<GdutSession> {
    if (!studentId.trim()) {
      throw new GdutError("BAD_CREDENTIALS", "学号不能为空");
    }
    if (!password) {
      throw new GdutError("BAD_CREDENTIALS", "密码不能为空");
    }

    // Fresh cookie jar per login: CAS `execution` is session-bound and single-use.
    const jar = new CookieJar();

    // 1. Fetch login page via jxfw SSO entry so CAS attaches `?service=...`
    const pageResult = await followRedirects(jar, this.hosts.jxfwSsoLogin, {
      headers: browserNavigationHeaders(null, "none"),
    });
    if (pageResult.statusCode !== 200) {
      throw new GdutError("HTTP", `获取统一认证登录页失败 (HTTP ${pageResult.statusCode})`, {
        statusCode: pageResult.statusCode,
        detail: pageResult.chain.join(" -> "),
      });
    }
    if (!looksLikeLoginPage(pageResult.body) && HtmlResponseClassifier.isServerErrorPage(pageResult.body)) {
      throw HtmlResponseClassifier.classifyUnexpectedHtml(pageResult.body, "统一认证登录页");
    }

    // 2. Parse `#pwdFromId`
    const form = parseLoginPage(pageResult.body, pageResult.finalUrl);
    if (!form.hasUsableSalt()) {
      throw new GdutError("PARSE", "统一认证登录页缺少有效的密码加密盐 (pwdEncryptSalt)");
    }

    // 3. Check slider captcha requirement before submitting (never auto-retry)
    const captchaNeed = await this.checkCaptchaRequired(jar, studentId);
    if (captchaNeed) {
      throw new GdutError(
        "CAPTCHA_REQUIRED",
        "统一认证触发了滑块验证码。请先在浏览器登录一次教务系统解除风控后重试。",
      );
    }

    // 4. Encrypt password & build form body (preserve empty-name salt field, never send passwordText)
    const cipher = encryptPassword(password, form.salt);
    const fields = new FormFields();
    for (const h of form.hiddenFields) {
      fields.add(h.name, h.value);
    }
    fields.set("username", studentId);
    fields.set("password", cipher);
    fields.set("captcha", "");
    fields.set("rememberMe", "true");

    // 5. POST to `/authserver/login?service=...`
    const submitUrl = form.submitUrl();
    const postResult = await followRedirects(jar, submitUrl, {
      method: "POST",
      headers: {
        ...browserNavigationHeaders(pageResult.finalUrl, "same-origin"),
        Origin: originOf(submitUrl),
        "Content-Type": "application/x-www-form-urlencoded",
        "Cache-Control": "max-age=0",
      },
      body: fields.encode(),
      refererForHops: pageResult.finalUrl,
    });

    // 6. Evaluate response
    this.evaluateLoginResponse(postResult, this.hosts.jxfwHost);

    // 7. Verify jxfw session is actually live
    await this.verifyJxfwSession(jar);

    // 8. Resolve student ID & reject non-undergraduates
    const resolvedId = (await this.fetchStudentId(jar)) ?? studentId.trim();
    const userType = userTypeFromStudentId(resolvedId);
    if (userType !== "UNDERGRADUATE") {
      throw new GdutError(
        "UNSUPPORTED_USER_TYPE",
        `当前仅支持本科生账号，检测到账号类型: ${userType}`,
      );
    }

    // 9. Assert jxfw JSESSIONID cookie exists
    if (!jar.hasCookie("JSESSIONID", this.hosts.jxfwHost)) {
      throw new GdutError("SERVER_ERROR", "统一认证已通过，但未能获取教务系统会话，请稍后重试");
    }

    return {
      studentId: resolvedId,
      userType,
      cookies: jar.snapshot(),
      updatedAt: new Date().toISOString(),
    };
  }

  private async checkCaptchaRequired(jar: CookieJar, studentId: string): Promise<boolean> {
    const url = new URL(this.hosts.authCheckCaptcha);
    url.searchParams.set("username", studentId);
    url.searchParams.set("_", String(Date.now()));
    try {
      const resp = await fetchWithCookies(jar, url.toString(), {
        headers: browserXhrHeaders(this.hosts.authLogin),
      });
      if (resp.status !== 200) return false;
      const body = await resp.text();
      const parsed = JSON.parse(body) as { isNeed?: boolean };
      return parsed.isNeed === true;
    } catch {
      return false;
    }
  }

  private evaluateLoginResponse(
    result: { finalUrl: string; statusCode: number; body: string; chain: string[] },
    expectedHost: string,
  ): void {
    const targetLower = expectedHost.toLowerCase();
    const onTarget =
      new URL(result.finalUrl).hostname.toLowerCase() === targetLower ||
      result.chain.some((hop) => hop.toLowerCase().includes(targetLower));

    if (looksLikeLoginPage(result.body)) {
      const msg = extractLoginError(result.body);
      if (!msg) {
        throw new GdutError("PARSE", "登录请求返回了登录页，但未找到错误提示（可能被风控拦截）", {
          detail: result.chain.join(" -> "),
        });
      }
      if (msg.includes("验证码") || msg.includes("滑块")) {
        throw new GdutError("CAPTCHA_REQUIRED", `登录需要验证码: ${msg}`);
      }
      throw new GdutError("BAD_CREDENTIALS", `登录失败: ${msg}`);
    }

    if (result.statusCode < 200 || result.statusCode >= 300) {
      throw new GdutError("HTTP", `登录跳转异常 (HTTP ${result.statusCode})`, {
        statusCode: result.statusCode,
        detail: result.chain.join(" -> "),
      });
    }

    if (onTarget) {
      if (HtmlResponseClassifier.isServerErrorPage(result.body)) {
        throw HtmlResponseClassifier.classifyUnexpectedHtml(result.body, "教务系统");
      }
      return;
    }

    throw new GdutError("PARSE", `登录未跳转到 ${expectedHost}`, {
      detail: `finalUrl=${result.finalUrl} chain=${result.chain.join(" -> ")}`,
    });
  }

  private async verifyJxfwSession(jar: CookieJar): Promise<void> {
    const resp = await fetchWithCookies(jar, this.hosts.jxfwHome, {
      headers: browserNavigationHeaders(this.hosts.jxfwHome, "same-origin"),
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location") ?? "";
      await resp.arrayBuffer().catch(() => undefined);
      if (loc.toLowerCase().includes(this.hosts.authserverHost.toLowerCase())) {
        throw new GdutError("SERVER_ERROR", "统一认证已通过，但教务系统未能建立会话，请稍后重试", {
          detail: `302 -> ${loc}`,
        });
      }
      return;
    }
    if (resp.status < 200 || resp.status >= 300) {
      await resp.arrayBuffer().catch(() => undefined);
      throw new GdutError("HTTP", `校验教务首页失败 (HTTP ${resp.status})`, {
        statusCode: resp.status,
      });
    }
    const body = await resp.text();
    if (HtmlResponseClassifier.isServerErrorPage(body)) {
      throw HtmlResponseClassifier.classifyUnexpectedHtml(body, "教务首页");
    }
  }

  private async fetchStudentId(jar: CookieJar): Promise<string | null> {
    try {
      const resp = await fetchWithCookies(jar, this.hosts.authUserConf, {
        headers: browserNavigationHeaders(this.hosts.authLogin, "same-origin"),
      });
      if (resp.status !== 200) return null;
      const body = await resp.text();
      return STUDENT_ID_REGEX.exec(body)?.[1] ?? null;
    } catch {
      return null;
    }
  }
}
