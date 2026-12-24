import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createGdutMcpServer } from "../server.js";
import type { GdutService } from "../service/gdut-service.js";
import { OAuthError, OAuthManager, type PendingAuthRequest } from "./oauth.js";

const MAX_FORM_BODY_BYTES = 64 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface HttpServerOptions {
  host: string;
  port: number;
  publicUrl?: string;
  mcpPath?: string;
  noAuth?: boolean;
}

export interface StartedHttpServer {
  server: Server;
  url: string;
  publicBaseUrl: string;
  mcpPath: string;
  close: () => Promise<void>;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized);
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version",
  );
  res.setHeader("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id");
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload));
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(payload);
}

function sendHtml(
  res: ServerResponse,
  statusCode: number,
  html: string,
  extraFormActionOrigin?: string,
): void {
  const formAction = extraFormActionOrigin
    ? `'self' ${extraFormActionOrigin}`
    : "'self'";
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(html));
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}`,
  );
  res.end(html);
}

function redirectOriginOf(redirectUri: string): string | undefined {
  try {
    return new URL(redirectUri).origin;
  } catch {
    return undefined;
  }
}

function sendRedirect(res: ServerResponse, location: string): void {
  res.statusCode = 302;
  res.setHeader("Location", location);
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderConsentPage(pending: PendingAuthRequest, errorMessage?: string): string {
  let redirectHost = pending.redirectUri;
  try {
    redirectHost = new URL(pending.redirectUri).host;
  } catch {
    // keep raw string
  }
  const errorBlock = errorMessage
    ? `<div class="err">${escapeHtml(errorMessage)}</div>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize GDUTDay MCP</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; min-height: 100vh; margin: 0; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
  .card { width: 100%; max-width: 400px; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.4); }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { font-size: 14px; color: #94a3b8; line-height: 1.5; margin: 0 0 16px; }
  code { background: #0f172a; padding: 2px 6px; border-radius: 4px; color: #cbd5e1; word-break: break-all; }
  label { display: block; font-size: 13px; margin-bottom: 6px; color: #cbd5e1; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 15px; margin-bottom: 16px; }
  .actions { display: flex; flex-direction: row-reverse; gap: 10px; }
  button { flex: 1; padding: 10px 14px; border-radius: 8px; border: 0; font-size: 14px; font-weight: 600; cursor: pointer; }
  .approve { background: #2563eb; color: #fff; }
  .deny { background: #334155; color: #e2e8f0; }
  .err { background: #7f1d1d; color: #fecaca; padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-bottom: 14px; }
</style>
</head>
<body>
  <div class="card">
    <h1>Authorize GDUTDay MCP</h1>
    <p>Grant access to your GDUT schedule, exams, grades, and free classroom tools.<br>
    Redirect target: <code>${escapeHtml(redirectHost)}</code></p>
    ${errorBlock}
    <form method="post" action="/oauth/authorize/decision">
      <input type="hidden" name="req_id" value="${escapeHtml(pending.reqId)}">
      <label for="passphrase">Approval Passphrase</label>
      <input id="passphrase" name="passphrase" type="password" autocomplete="current-password" autofocus>
      <div class="actions">
        <button class="approve" type="submit" name="action" value="approve">Approve</button>
        <button class="deny" type="submit" name="action" value="deny">Deny</button>
      </div>
    </form>
  </div>
</body>
</html>`;
}

function renderErrorPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; min-height: 100vh; margin: 0; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
  .card { width: 100%; max-width: 400px; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; }
  h1 { font-size: 18px; margin: 0 0 8px; color: #fca5a5; }
  p { font-size: 14px; color: #cbd5e1; line-height: 1.5; margin: 0; }
</style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`;
}

function readRawBody(req: IncomingMessage, limitBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new OAuthError("invalid_request", "Request body too large.", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => reject(err));
  });
}

async function parseFormOrJsonBody(req: IncomingMessage): Promise<Record<string, string>> {
  const contentType = (req.headers["content-type"] ?? "").toLowerCase();
  const raw = await readRawBody(req, MAX_FORM_BODY_BYTES);
  if (!raw.trim()) return {};
  if (contentType.includes("application/json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new OAuthError("invalid_request", "Malformed JSON body.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new OAuthError("invalid_request", "JSON body must be an object.");
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
    }
    return out;
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

function decodeFormComponent(value: string): string {
  try {
    return decodeURIComponent(value.replaceAll("+", " "));
  } catch {
    return value;
  }
}

function extractClientCredentials(
  req: IncomingMessage,
  body: Record<string, string>,
): { clientId: string; clientSecret: string } | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.toLowerCase().startsWith("basic ")) {
    const b64 = authHeader.slice(6).trim();
    const decoded = Buffer.from(b64, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    if (colon < 0) return null;
    return {
      clientId: decodeFormComponent(decoded.slice(0, colon)),
      clientSecret: decodeFormComponent(decoded.slice(colon + 1)),
    };
  }
  if (body.client_id && body.client_secret) {
    return { clientId: body.client_id, clientSecret: body.client_secret };
  }
  return null;
}

function getClientIp(req: IncomingMessage): string {
  const remote = req.socket.remoteAddress ?? "unknown";
  const normalizedRemote = remote.replace(/^::ffff:/, "");
  if (isLoopbackHost(normalizedRemote)) {
    const xff = req.headers["x-forwarded-for"];
    const first = Array.isArray(xff) ? xff[0] : xff?.split(",")[0];
    if (first && first.trim()) return first.trim();
  }
  return normalizedRemote;
}

function buildRedirectUrl(
  baseRedirectUri: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(baseRedirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) url.searchParams.set(k, v);
  }
  return url.toString();
}

export async function startHttpServer(
  service: GdutService,
  options: HttpServerOptions,
): Promise<StartedHttpServer> {
  const mcpPathRaw = options.mcpPath ?? "/mcp";
  const mcpPath = mcpPathRaw.startsWith("/") ? mcpPathRaw.replace(/\/+$/, "") || "/mcp" : `/${mcpPathRaw}`;
  const noAuth = Boolean(options.noAuth);

  if (noAuth && !isLoopbackHost(options.host)) {
    throw new Error(
      `Refusing to bind unauthenticated HTTP server to non-loopback host "${options.host}".`,
    );
  }

  const oauth = noAuth ? null : new OAuthManager(service.paths.oauthFile);
  if (oauth && !oauth.isConfigured()) {
    throw new Error(
      `OAuth config not found at ${service.paths.oauthFile}. Run "gdutday-mcp oauth-init --issuer <https://your-domain>" first.`,
    );
  }

  const configuredIssuer = oauth ? oauth.getConfig().issuer : undefined;
  let publicBaseUrl = (
    options.publicUrl?.trim() ||
    configuredIssuer ||
    `http://${options.host}:${options.port}`
  ).replace(/\/+$/, "");

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    setCorsHeaders(res);

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? "/", publicBaseUrl);
    const pathname = reqUrl.pathname;

    res.once("finish", () => {
      process.stderr.write(`[http] ${req.method} ${pathname} -> ${res.statusCode}\n`);
    });

    if (req.method === "GET" && pathname === "/healthz") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (oauth && req.method === "GET") {
      if (
        pathname === "/.well-known/oauth-protected-resource" ||
        pathname === `/.well-known/oauth-protected-resource${mcpPath}`
      ) {
        sendJson(res, 200, oauth.getProtectedResourceMetadata(publicBaseUrl, mcpPath), {
          "Cache-Control": "no-store",
        });
        return;
      }
      if (
        pathname === "/.well-known/oauth-authorization-server" ||
        pathname === `/.well-known/oauth-authorization-server${mcpPath}`
      ) {
        sendJson(res, 200, oauth.getAuthorizationServerMetadata(publicBaseUrl), {
          "Cache-Control": "no-store",
        });
        return;
      }
    }

    const handleAuthorizeInit = (
      params: URLSearchParams | Record<string, string>,
      targetRes: ServerResponse,
    ): void => {
      const read = (key: string): string =>
        params instanceof URLSearchParams ? (params.get(key) ?? "") : (params[key] ?? "");

      const responseType = read("response_type");
      const clientId = read("client_id");
      const redirectUri = read("redirect_uri");
      const state = read("state") || undefined;
      const scope = read("scope") || undefined;
      const codeChallenge = read("code_challenge") || undefined;
      const codeChallengeMethod = read("code_challenge_method") || undefined;
      const resource = read("resource") || undefined;

      if (!oauth!.verifyClientId(clientId)) {
        sendHtml(targetRes, 400, renderErrorPage("Invalid Client", "Unknown OAuth client_id."));
        return;
      }
      if (!redirectUri || !oauth!.isAllowedRedirectUri(redirectUri)) {
        sendHtml(
          targetRes,
          400,
          renderErrorPage("Invalid Redirect URI", "This redirect_uri is not allowed."),
        );
        return;
      }
      if (responseType !== "code") {
        sendRedirect(
          targetRes,
          buildRedirectUrl(redirectUri, {
            error: "unsupported_response_type",
            error_description: "Only response_type=code is supported.",
            state,
            iss: publicBaseUrl,
          }),
        );
        return;
      }
      if (codeChallenge && codeChallengeMethod !== "S256") {
        sendRedirect(
          targetRes,
          buildRedirectUrl(redirectUri, {
            error: "invalid_request",
            error_description: "Only code_challenge_method=S256 is supported.",
            state,
            iss: publicBaseUrl,
          }),
        );
        return;
      }

      const pending = oauth!.createPendingAuth({
        clientId,
        redirectUri,
        state,
        scope,
        codeChallenge,
        codeChallengeMethod,
        resource,
      });
      sendHtml(targetRes, 200, renderConsentPage(pending), redirectOriginOf(pending.redirectUri));
    };

    const handleAuthorizeDecision = (
      body: Record<string, string>,
      targetReq: IncomingMessage,
      targetRes: ServerResponse,
    ): void => {
      const reqId = body.req_id ?? "";
      const pending = oauth!.getPendingAuth(reqId);
      if (!pending) {
        sendHtml(
          targetRes,
          400,
          renderErrorPage(
            "Request Expired",
            "Authorization request expired or was already used. Please restart from your MCP client.",
          ),
        );
        return;
      }

      if (body.action === "deny") {
        oauth!.consumePendingAuth(reqId);
        sendRedirect(
          targetRes,
          buildRedirectUrl(pending.redirectUri, {
            error: "access_denied",
            error_description: "User denied authorization.",
            state: pending.state,
            iss: publicBaseUrl,
          }),
        );
        return;
      }

      const ip = getClientIp(targetReq);
      if (oauth!.isRateLimited(ip)) {
        sendHtml(
          targetRes,
          429,
          renderConsentPage(pending, "Too many failed attempts. Please try again later."),
          redirectOriginOf(pending.redirectUri),
        );
        return;
      }

      const passphrase = body.passphrase ?? "";
      if (!oauth!.verifyPassphrase(passphrase)) {
        oauth!.recordAuthFailure(ip);
        sendHtml(
          targetRes,
          401,
          renderConsentPage(pending, "Invalid approval passphrase."),
          redirectOriginOf(pending.redirectUri),
        );
        return;
      }

      oauth!.clearAuthFailures(ip);
      const consumed = oauth!.consumePendingAuth(reqId);
      if (!consumed) {
        sendHtml(
          targetRes,
          400,
          renderErrorPage("Request Expired", "Authorization request already used."),
        );
        return;
      }
      const code = oauth!.issueAuthorizationCode(consumed);
      sendRedirect(
        targetRes,
        buildRedirectUrl(consumed.redirectUri, {
          code,
          state: consumed.state,
          iss: publicBaseUrl,
        }),
      );
    };

    if (oauth && pathname === "/oauth/authorize/decision") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
        return;
      }
      let body: Record<string, string>;
      try {
        body = await parseFormOrJsonBody(req);
      } catch (err) {
        if (err instanceof OAuthError) {
          sendHtml(res, err.statusCode, renderErrorPage("Invalid Request", err.message));
          return;
        }
        throw err;
      }
      handleAuthorizeDecision(body, req, res);
      return;
    }

    if (oauth && pathname === "/oauth/authorize") {
      if (req.method === "GET") {
        handleAuthorizeInit(reqUrl.searchParams, res);
        return;
      }

      if (req.method === "POST") {
        let body: Record<string, string>;
        try {
          body = await parseFormOrJsonBody(req);
        } catch (err) {
          if (err instanceof OAuthError) {
            sendHtml(res, err.statusCode, renderErrorPage("Invalid Request", err.message));
            return;
          }
          throw err;
        }

        if (!body.req_id && (body.client_id || body.response_type)) {
          handleAuthorizeInit(body, res);
          return;
        }
        handleAuthorizeDecision(body, req, res);
        return;
      }

      sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, POST" });
      return;
    }

    if (oauth && pathname === "/oauth/token" && req.method === "POST") {
      try {
        const body = await parseFormOrJsonBody(req);
        const creds = extractClientCredentials(req, body);
        if (!creds || !oauth.verifyClient(creds.clientId, creds.clientSecret)) {
          sendJson(
            res,
            401,
            { error: "invalid_client", error_description: "Invalid client credentials." },
            {
              "Cache-Control": "no-store",
              Pragma: "no-cache",
              "WWW-Authenticate": 'Basic realm="gdutday-mcp"',
            },
          );
          return;
        }

        const grantType = body.grant_type ?? "";
        if (grantType === "authorization_code") {
          const code = body.code ?? "";
          if (!code) throw new OAuthError("invalid_request", "Missing authorization code.");
          const tokens = oauth.exchangeAuthorizationCode({
            clientId: creds.clientId,
            code,
            redirectUri: body.redirect_uri || undefined,
            codeVerifier: body.code_verifier || undefined,
          });
          sendJson(res, 200, tokens, {
            "Cache-Control": "no-store",
            Pragma: "no-cache",
          });
          return;
        }

        if (grantType === "refresh_token") {
          const refreshToken = body.refresh_token ?? "";
          if (!refreshToken) throw new OAuthError("invalid_request", "Missing refresh_token.");
          const tokens = oauth.exchangeRefreshToken({
            clientId: creds.clientId,
            refreshToken,
            scope: body.scope || undefined,
          });
          sendJson(res, 200, tokens, {
            "Cache-Control": "no-store",
            Pragma: "no-cache",
          });
          return;
        }

        throw new OAuthError("unsupported_grant_type", `Unsupported grant_type: ${grantType}`);
      } catch (err) {
        if (err instanceof OAuthError) {
          sendJson(res, err.statusCode, err.toJson(), {
            "Cache-Control": "no-store",
            Pragma: "no-cache",
          });
          return;
        }
        throw err;
      }
    }

    if (oauth && pathname === "/oauth/revoke" && req.method === "POST") {
      try {
        const body = await parseFormOrJsonBody(req);
        const creds = extractClientCredentials(req, body);
        if (!creds || !oauth.verifyClient(creds.clientId, creds.clientSecret)) {
          sendJson(
            res,
            401,
            { error: "invalid_client", error_description: "Invalid client credentials." },
            { "WWW-Authenticate": 'Basic realm="gdutday-mcp"' },
          );
          return;
        }
        if (body.token) {
          oauth.revokeToken(body.token, creds.clientId);
        }
        sendJson(res, 200, {}, { "Cache-Control": "no-store" });
        return;
      } catch (err) {
        if (err instanceof OAuthError) {
          sendJson(res, err.statusCode, err.toJson(), { "Cache-Control": "no-store" });
          return;
        }
        throw err;
      }
    }

    if (pathname === mcpPath) {
      if (oauth) {
        const authHeader = req.headers.authorization ?? "";
        const token = authHeader.toLowerCase().startsWith("bearer ")
          ? authHeader.slice(7).trim()
          : "";
        const verified = token ? oauth.verifyBearerToken(token) : null;
        if (!verified) {
          const metaUrl = `${publicBaseUrl}/.well-known/oauth-protected-resource${mcpPath}`;
          sendJson(
            res,
            401,
            { error: "unauthorized", error_description: "Missing or invalid bearer token." },
            {
              "WWW-Authenticate": `Bearer realm="gdutday-mcp", resource_metadata="${metaUrl}"`,
            },
          );
          return;
        }
        (req as IncomingMessage & { auth?: unknown }).auth = {
          token: verified.token,
          clientId: verified.clientId,
          scopes: verified.scopes,
          expiresAt: Math.floor(verified.expiresAt / 1000),
        };
      }

      if (req.method !== "POST") {
        sendJson(
          res,
          405,
          {
            jsonrpc: "2.0",
            error: { code: -32000, message: "Method not allowed. Use POST on stateless MCP endpoint." },
            id: null,
          },
          { Allow: "POST" },
        );
        return;
      }

      const mcpServer = createGdutMcpServer(service);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      res.once("close", () => {
        void transport.close();
        void mcpServer.close();
      });
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[http] unhandled error: ${message}\n`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal_error" });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === "object" ? addr.port : options.port;
  const listenHost = options.host.includes(":") ? `[${options.host}]` : options.host;
  const url = `http://${listenHost}:${actualPort}${mcpPath}`;
  if (!options.publicUrl && !configuredIssuer) {
    publicBaseUrl = `http://${listenHost}:${actualPort}`;
  }

  return {
    server,
    url,
    publicBaseUrl,
    mcpPath,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
