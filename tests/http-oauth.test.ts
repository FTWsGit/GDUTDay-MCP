import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHttpServer, type StartedHttpServer } from "../src/http/http-server.js";
import { initOAuthConfig, OAuthManager, type OAuthInitResult } from "../src/http/oauth.js";
import { GdutService } from "../src/service/gdut-service.js";

function makePkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  return { verifier, challenge };
}

function extractReqId(html: string): string {
  const m = /name="req_id"\s+value="([^"]+)"/.exec(html);
  if (!m?.[1]) throw new Error("req_id not found in consent HTML");
  return m[1];
}

describe("Streamable HTTP + OAuth 2.1 server", () => {
  let dataDir: string;
  let service: GdutService;
  let oauthInit: OAuthInitResult;
  let started: StartedHttpServer;
  let baseUrl: string;
  const redirectUri = "https://oauth-redirect.googleusercontent.com/r/test-app";

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "gdut-mcp-http-"));
    service = new GdutService({ dataDir });
    oauthInit = initOAuthConfig(service.paths, {
      issuer: "https://example.test",
    });
    started = await startHttpServer(service, {
      host: "127.0.0.1",
      port: 0,
      publicUrl: "https://example.test",
    });
    baseUrl = started.url.replace(/\/mcp$/, "");
  });

  afterAll(async () => {
    await started.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("serves healthz and OAuth discovery metadata", async () => {
    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const prm = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    expect(prm.status).toBe(200);
    expect(await prm.json()).toMatchObject({
      resource: "https://example.test/mcp",
      authorization_servers: ["https://example.test"],
      bearer_methods_supported: ["header"],
    });

    const asm = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    expect(asm.status).toBe(200);
    expect(await asm.json()).toMatchObject({
      issuer: "https://example.test",
      authorization_endpoint: "https://example.test/oauth/authorize",
      token_endpoint: "https://example.test/oauth/token",
      revocation_endpoint: "https://example.test/oauth/revoke",
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("rejects unauthenticated MCP requests with WWW-Authenticate resource_metadata", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    const wwwAuth = res.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain(
      'resource_metadata="https://example.test/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("rejects untrusted redirect_uri and invalid client_id on /oauth/authorize", async () => {
    const badRedirect = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(oauthInit.clientId)}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}`,
    );
    expect(badRedirect.status).toBe(400);

    const badClient = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=wrong&redirect_uri=${encodeURIComponent(redirectUri)}`,
    );
    expect(badClient.status).toBe(400);
  });

  it("completes full OAuth 2.1 + PKCE flow, calls MCP over Streamable HTTP, rotates refresh token, persists across restart, and revokes", async () => {
    const pkce = makePkce();
    const state = "state-xyz-123";

    const authPageRes = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(oauthInit.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}&code_challenge=${encodeURIComponent(pkce.challenge)}&code_challenge_method=S256`,
    );
    expect(authPageRes.status).toBe(200);
    const authCsp = authPageRes.headers.get("content-security-policy") ?? "";
    expect(authCsp).toContain("default-src 'none'");
    expect(authCsp).toContain("frame-ancestors 'none'");
    expect(authCsp).not.toContain("form-action");
    const consentHtml = await authPageRes.text();
    const firstBtn = /<button[^>]*value="([^"]+)"/.exec(consentHtml)?.[1];
    expect(firstBtn).toBe("approve");
    const reqId = extractReqId(consentHtml);

    // Wrong passphrase should fail without consuming the pending request.
    const wrongPass = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        req_id: reqId,
        action: "approve",
        passphrase: "wrong-password",
      }),
      redirect: "manual",
    });
    expect(wrongPass.status).toBe(401);

    // Valid passphrase redirects with code, state, and iss.
    const okAuth = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        req_id: reqId,
        action: "approve",
        passphrase: oauthInit.passphrase,
      }),
      redirect: "manual",
    });
    expect(okAuth.status).toBe(302);
    const location = new URL(okAuth.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(redirectUri);
    expect(location.searchParams.get("state")).toBe(state);
    expect(location.searchParams.get("iss")).toBe("https://example.test");
    const code = location.searchParams.get("code")!;
    expect(code).toBeTruthy();

    // Wrong client_secret must fail.
    const badClient = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: oauthInit.clientId,
        client_secret: "wrong",
        code_verifier: pkce.verifier,
      }),
    });
    expect(badClient.status).toBe(401);

    // Authorize a second code to test wrong PKCE verifier rejection.
    const pkce2 = makePkce();
    const authPage2 = await fetch(
      `${baseUrl}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(oauthInit.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(pkce2.challenge)}&code_challenge_method=S256`,
    );
    const reqId2 = extractReqId(await authPage2.text());
    const okAuth2 = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        req_id: reqId2,
        action: "approve",
        passphrase: oauthInit.passphrase,
      }),
      redirect: "manual",
    });
    const code2 = new URL(okAuth2.headers.get("location")!).searchParams.get("code")!;
    const badVerifier = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code2,
        redirect_uri: redirectUri,
        client_id: oauthInit.clientId,
        client_secret: oauthInit.clientSecret,
        code_verifier: "wrong-verifier",
      }),
    });
    expect(badVerifier.status).toBe(400);
    expect((await badVerifier.json()).error).toBe("invalid_grant");

    // Valid token exchange with client_secret_post.
    const tokenRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: oauthInit.clientId,
        client_secret: oauthInit.clientSecret,
        code_verifier: pkce.verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
      expires_in: number;
    };
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.expires_in).toBe(86400);

    // Reusing the same authorization code fails.
    const replay = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: oauthInit.clientId,
        client_secret: oauthInit.clientSecret,
        code_verifier: pkce.verifier,
      }),
    });
    expect(replay.status).toBe(400);

    // Connect official StreamableHTTPClientTransport with Bearer token.
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
        },
      },
    });
    const client = new Client({ name: "http-test-client", version: "1.0.0" });
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((t) => t.name).sort()).toEqual([
        "get_auth_status",
        "get_class_schedule",
        "get_exams",
        "get_free_classrooms",
        "get_grades",
        "get_my_schedule",
        "search_classes",
      ]);

      const statusRes = await client.callTool({ name: "get_auth_status", arguments: {} });
      const content = statusRes.content as Array<{ type: string; text: string }>;
      expect(JSON.parse(content[0]!.text)).toMatchObject({ loggedIn: false });
    } finally {
      await client.close();
    }

    // Refresh using client_secret_basic; old refresh token must be rotated out.
    const basicAuth = Buffer.from(
      `${encodeURIComponent(oauthInit.clientId)}:${encodeURIComponent(oauthInit.clientSecret)}`,
      "utf8",
    ).toString("base64");
    const refreshRes = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basicAuth}`,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);

    // Persisted token survives a fresh OAuthManager instance (restart simulation).
    const freshManager = new OAuthManager(service.paths.oauthFile);
    expect(freshManager.verifyBearerToken(refreshed.access_token)?.clientId).toBe(
      oauthInit.clientId,
    );

    // Revoke refreshed access token and verify /mcp returns 401.
    const revokeRes = await fetch(`${baseUrl}/oauth/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basicAuth}`,
      },
      body: new URLSearchParams({ token: refreshed.access_token }),
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${refreshed.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("supports POST /oauth/authorize initiation and /oauth/authorize/decision submission", async () => {
    const pkce = makePkce();
    const initRes = await fetch(`${baseUrl}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        response_type: "code",
        client_id: oauthInit.clientId,
        redirect_uri: redirectUri,
        state: "post-init",
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
      }),
    });
    expect(initRes.status).toBe(200);
    const initCsp = initRes.headers.get("content-security-policy") ?? "";
    expect(initCsp).toContain("default-src 'none'");
    expect(initCsp).toContain("frame-ancestors 'none'");
    expect(initCsp).not.toContain("form-action");
    const reqId = extractReqId(await initRes.text());

    const decisionRes = await fetch(`${baseUrl}/oauth/authorize/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        req_id: reqId,
        action: "approve",
        passphrase: oauthInit.passphrase,
      }),
      redirect: "manual",
    });
    expect(decisionRes.status).toBe(302);
    const loc = new URL(decisionRes.headers.get("location")!);
    expect(loc.searchParams.get("state")).toBe("post-init");
    expect(loc.searchParams.get("code")).toBeTruthy();
  });

  it("refuses unauthenticated binding to non-loopback host", async () => {
    await expect(
      startHttpServer(service, {
        host: "0.0.0.0",
        port: 0,
        noAuth: true,
      }),
    ).rejects.toThrow(/non-loopback/);
  });
});
