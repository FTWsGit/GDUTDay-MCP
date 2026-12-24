import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CookieJar } from "../src/protocol/cookies.js";
import { createTestHosts } from "../src/protocol/endpoints.js";
import { ensureJwcwxSession } from "../src/protocol/jwcwx.js";
import { JxfwClient } from "../src/protocol/jxfw.js";

describe("live GDUT protocol quirks", () => {
  let server: Server;
  let baseUrl: string;
  let homeRedirect = "/login!welcome.action";
  let setJwcwxCookie = true;
  let casPhase = 0;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      if (url.pathname === "/") {
        res.writeHead(302, { Location: `${baseUrl}${homeRedirect}` });
        res.end();
        return;
      }
      if (url.pathname === "/login/cas" && !url.searchParams.has("ticket")) {
        if (casPhase > 0) {
          res.writeHead(500, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<html><title>广东工业大学</title><body>系统发生不可预计的异常</body></html>");
          return;
        }
        casPhase = 1;
        res.writeHead(302, {
          Location: `${baseUrl}/login/cas?ticket=ST-123`,
        });
        res.end();
        return;
      }
      if (url.pathname === "/login/cas" && url.searchParams.has("ticket")) {
        const headers: Record<string, string> = {
          Location: `${baseUrl}/login/cas`,
        };
        if (setJwcwxCookie) {
          headers["Set-Cookie"] = "JSESSIONID=jwcwx-ok; Path=/";
        }
        res.writeHead(302, headers);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("probeSession treats /login!welcome.action redirect as valid and /authserver/login as expired", async () => {
    const hosts = createTestHosts(baseUrl);
    const client = new JxfwClient(new CookieJar(), hosts);

    homeRedirect = "/login!welcome.action";
    expect(await client.probeSession()).toBe(true);

    homeRedirect = "/authserver/login?service=x";
    expect(await client.probeSession()).toBe(false);
  });

  it("ensureJwcwxSession tolerates final 500 when ticket exchange already issued jwcwx JSESSIONID", async () => {
    const hosts = createTestHosts(baseUrl);

    setJwcwxCookie = true;
    casPhase = 0;
    const jarOk = new CookieJar();
    await ensureJwcwxSession(jarOk, hosts);
    expect(jarOk.hasCookie("JSESSIONID", hosts.jwcwxHost)).toBe(true);

    setJwcwxCookie = false;
    casPhase = 0;
    const jarFail = new CookieJar();
    await expect(ensureJwcwxSession(jarFail, hosts)).rejects.toMatchObject({ code: "HTTP", statusCode: 500 });
  });
});
