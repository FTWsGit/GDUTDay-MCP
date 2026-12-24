import { GdutError } from "../errors.js";
import type { CookieJar } from "./cookies.js";
import { PRODUCTION_HOSTS, type GdutHosts } from "./endpoints.js";
import { browserNavigationHeaders } from "./headers.js";
import { followRedirects, HtmlResponseClassifier, snippet } from "./http.js";

/**
 * Exchanges an existing authserver TGT cookie for a jwcwx session cookie
 * without re-submitting credentials. Upgrades jwcwx's HTTP 302 downgrade
 * back to HTTPS for known GDUT hosts.
 */
export async function ensureJwcwxSession(
  jar: CookieJar,
  hosts: GdutHosts = PRODUCTION_HOSTS,
): Promise<void> {
  const isHttps = hosts.jwcwxCasLogin.startsWith("https://");
  const upgradeHttpHosts = isHttps
    ? new Set([
        hosts.jwcwxHost.toLowerCase(),
        hosts.authserverHost.toLowerCase(),
        hosts.jxfwHost.toLowerCase(),
      ])
    : undefined;

  const result = await followRedirects(jar, hosts.jwcwxCasLogin, {
    headers: browserNavigationHeaders(`${hosts.jwcwxBase}/login`, "none"),
    maxHops: 8,
    upgradeHttpHosts,
  });

  if (result.finalUrl.toLowerCase().includes("/login/openid")) {
    throw new GdutError("SESSION_EXPIRED", "无法通过统一认证打通空闲教室系统，请重新登录", {
      detail: result.chain.join(" -> "),
    });
  }
  if (HtmlResponseClassifier.isLoginPage(result.body)) {
    throw new GdutError("SESSION_EXPIRED", "统一认证会话已过期，无法打通空闲教室系统", {
      detail: result.chain.join(" -> "),
    });
  }
  if (result.statusCode < 200 || result.statusCode >= 300) {
    // Live jwcwx quirk (observed 2026-12): after validating `?ticket=ST-...` and
    // issuing a working JSESSIONID cookie, the final landing GET /login/cas may
    // return HTTP 500 ("系统发生不可预计的异常"). Accept when ticket exchange
    // completed and the jwcwx JSESSIONID cookie is already present.
    const exchangedTicket = result.chain.some((hop) => hop.includes("ticket="));
    const onJwcwx = new URL(result.finalUrl).hostname.toLowerCase() === hosts.jwcwxHost.toLowerCase();
    if (onJwcwx && exchangedTicket && jar.hasCookie("JSESSIONID", hosts.jwcwxHost)) {
      return;
    }
    throw new GdutError("HTTP", `打通空闲教室会话失败 (HTTP ${result.statusCode})`, {
      statusCode: result.statusCode,
      detail: `${result.chain.join(" -> ")} ${snippet(result.body, 150)}`,
    });
  }
  if (new URL(result.finalUrl).hostname.toLowerCase() !== hosts.jwcwxHost.toLowerCase()) {
    throw new GdutError("SESSION_EXPIRED", "统一认证会话未能跳转到空闲教室系统", {
      detail: result.chain.join(" -> "),
    });
  }
}
