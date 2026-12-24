export const CHROME_MAJOR_VERSION = 130;

export const USER_AGENT =
  `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
  `Chrome/${CHROME_MAJOR_VERSION}.0.6613.35 Safari/537.36`;

export const SEC_CH_UA =
  `"(Not(A:Brand";v="99", "Google Chrome";v="${CHROME_MAJOR_VERSION}", ` +
  `"Chromium";v="${CHROME_MAJOR_VERSION}"`;

export const SEC_CH_UA_FULL_VERSION_LIST =
  `"(Not(A:Brand";v="99.0.0.0", "Google Chrome";v="${CHROME_MAJOR_VERSION}", ` +
  `"Chromium";v="${CHROME_MAJOR_VERSION}"`;

export const SEC_CH_UA_PLATFORM = `"Linux"`;
export const SEC_CH_UA_MOBILE = "?0";

export function browserNavigationHeaders(
  referer?: string | null,
  sameSite: "none" | "same-origin" | "same-site" | "cross-site" = "same-site",
): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    Pragma: "no-cache",
    "Cache-Control": "no-cache",
    "Upgrade-Insecure-Requests": "1",
    "sec-ch-ua": SEC_CH_UA,
    "sec-ch-ua-full-version-list": SEC_CH_UA_FULL_VERSION_LIST,
    "sec-ch-ua-mobile": SEC_CH_UA_MOBILE,
    "sec-ch-ua-platform": SEC_CH_UA_PLATFORM,
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": sameSite,
    "sec-fetch-user": "?1",
  };
  if (referer) {
    headers.Referer = referer;
  }
  return headers;
}

export function browserXhrHeaders(referer: string): Record<string, string> {
  return {
    "User-Agent": USER_AGENT,
    Accept: "application/json, text/javascript, */*; q=0.01",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "X-Requested-With": "XMLHttpRequest",
    Referer: referer,
    "sec-ch-ua": SEC_CH_UA,
    "sec-ch-ua-mobile": SEC_CH_UA_MOBILE,
    "sec-ch-ua-platform": SEC_CH_UA_PLATFORM,
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
  };
}

export function originOf(rawUrl: string): string {
  const u = new URL(rawUrl);
  return u.origin;
}
