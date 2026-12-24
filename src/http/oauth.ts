import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ensurePrivateDir, type StoragePaths } from "../storage/paths.js";

export const DEFAULT_ALLOWED_REDIRECT_PREFIXES: readonly string[] = [
  "https://oauth-redirect.googleusercontent.com/",
  "https://oauth-redirect-sandbox.googleusercontent.com/",
  "https://vertexaisearch.cloud.google.com/",
  "https://gemini.google.com/",
  "http://localhost",
  "http://127.0.0.1",
];

export const DEFAULT_SCOPE = "mcp:tools";
export const ACCESS_TOKEN_TTL_SECONDS = 24 * 60 * 60;
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const PENDING_AUTH_TTL_MS = 10 * 60 * 1000;
const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 5;

export interface StoredTokenRecord {
  tokenHash: string;
  clientId: string;
  scope: string;
  expiresAt: number;
}

export interface PersistedOAuthConfig {
  issuer: string;
  clientId: string;
  clientSecretSalt: string;
  clientSecretHash: string;
  passphraseSalt: string;
  passphraseHash: string;
  allowedRedirectPrefixes: string[];
  accessTokens: StoredTokenRecord[];
  refreshTokens: StoredTokenRecord[];
}

export interface OAuthInitResult {
  issuer: string;
  resourceUrl: string;
  clientId: string;
  clientSecret: string;
  passphrase: string;
  allowedRedirectPrefixes: string[];
  oauthFile: string;
}

export interface PendingAuthRequest {
  reqId: string;
  clientId: string;
  redirectUri: string;
  state?: string;
  scope: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  resource?: string;
  expiresAt: number;
}

interface AuthCodeRecord {
  clientId: string;
  redirectUri: string;
  scope: string;
  codeChallenge?: string;
  resource?: string;
  expiresAt: number;
}

export interface VerifiedTokenInfo {
  token: string;
  clientId: string;
  scopes: string[];
  expiresAt: number;
}

export class OAuthError extends Error {
  constructor(
    public readonly oauthCode: string,
    message: string,
    public readonly statusCode = 400,
  ) {
    super(message);
    this.name = "OAuthError";
  }

  public toJson(): { error: string; error_description: string } {
    return { error: this.oauthCode, error_description: this.message };
  }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

function hashSecret(secret: string, saltHex: string): string {
  return scryptSync(secret, Buffer.from(saltHex, "hex"), 32).toString("hex");
}

function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function safeEqualHex(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length) return false;
  return timingSafeEqual(Buffer.from(aHex, "hex"), Buffer.from(bHex, "hex"));
}

function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  ensurePrivateDir(dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode });
  renameSync(tmpPath, filePath);
}

export function normalizeIssuerUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid issuer URL: ${raw}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Issuer URL must use http:// or https://: ${raw}`);
  }
  if (parsed.hash) {
    throw new Error(`Issuer URL must not contain a fragment: ${raw}`);
  }
  return parsed.toString().replace(/\/+$/, "");
}

function pruneTokens(config: PersistedOAuthConfig, nowMs: number): boolean {
  const prevAccess = config.accessTokens.length;
  const prevRefresh = config.refreshTokens.length;
  config.accessTokens = config.accessTokens.filter((t) => t.expiresAt > nowMs);
  config.refreshTokens = config.refreshTokens.filter((t) => t.expiresAt > nowMs);
  return config.accessTokens.length !== prevAccess || config.refreshTokens.length !== prevRefresh;
}

export function initOAuthConfig(
  paths: StoragePaths,
  opts: {
    issuer: string;
    passphrase?: string;
    extraRedirectPrefixes?: string[];
  },
): OAuthInitResult {
  const issuer = normalizeIssuerUrl(opts.issuer);
  const clientId = `gdut_${randomBytes(16).toString("hex")}`;
  const clientSecret = randomBytes(32).toString("base64url");
  const passphrase = opts.passphrase?.trim() || randomBytes(18).toString("base64url");

  const clientSecretSalt = randomBytes(16).toString("hex");
  const clientSecretHash = hashSecret(clientSecret, clientSecretSalt);
  const passphraseSalt = randomBytes(16).toString("hex");
  const passphraseHash = hashSecret(passphrase, passphraseSalt);

  const extra = (opts.extraRedirectPrefixes ?? []).map((p) => p.trim()).filter(Boolean);
  const allowedRedirectPrefixes = Array.from(
    new Set([...DEFAULT_ALLOWED_REDIRECT_PREFIXES, ...extra]),
  );

  const config: PersistedOAuthConfig = {
    issuer,
    clientId,
    clientSecretSalt,
    clientSecretHash,
    passphraseSalt,
    passphraseHash,
    allowedRedirectPrefixes,
    accessTokens: [],
    refreshTokens: [],
  };

  atomicWriteJson(paths.oauthFile, config, 0o600);

  return {
    issuer,
    resourceUrl: `${issuer}/mcp`,
    clientId,
    clientSecret,
    passphrase,
    allowedRedirectPrefixes,
    oauthFile: paths.oauthFile,
  };
}

export class OAuthManager {
  private readonly pendingAuths = new Map<string, PendingAuthRequest>();
  private readonly authCodes = new Map<string, AuthCodeRecord>();
  private readonly failureAttempts = new Map<string, number[]>();

  constructor(private readonly oauthFile: string) {}

  public isConfigured(): boolean {
    return existsSync(this.oauthFile);
  }

  public getConfig(): PersistedOAuthConfig {
    if (!existsSync(this.oauthFile)) {
      throw new Error(
        `OAuth config not found at ${this.oauthFile}. Run "gdutday-mcp oauth-init --issuer <https://your-domain>" first.`,
      );
    }
    const config = JSON.parse(readFileSync(this.oauthFile, "utf8")) as PersistedOAuthConfig;
    const pruned = pruneTokens(config, Date.now());
    if (pruned) {
      atomicWriteJson(this.oauthFile, config, 0o600);
    }
    return config;
  }

  private saveConfig(config: PersistedOAuthConfig): void {
    pruneTokens(config, Date.now());
    atomicWriteJson(this.oauthFile, config, 0o600);
  }

  public getProtectedResourceMetadata(publicBaseUrl: string, mcpPath: string) {
    const base = publicBaseUrl.replace(/\/+$/, "");
    return {
      resource: `${base}${mcpPath}`,
      authorization_servers: [base],
      bearer_methods_supported: ["header"],
      scopes_supported: [DEFAULT_SCOPE],
      resource_name: "GDUTDay MCP",
    };
  }

  public getAuthorizationServerMetadata(publicBaseUrl: string) {
    const base = publicBaseUrl.replace(/\/+$/, "");
    return {
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      revocation_endpoint: `${base}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [DEFAULT_SCOPE],
      authorization_response_iss_parameter_supported: true,
    };
  }

  public isAllowedRedirectUri(uri: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(uri);
    } catch {
      return false;
    }
    if (parsed.hash) return false;
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;

    const config = this.getConfig();
    for (const prefix of config.allowedRedirectPrefixes) {
      if (prefix === "http://localhost" || prefix === "http://127.0.0.1") {
        const expected = new URL(prefix);
        if (parsed.protocol === "http:" && parsed.hostname === expected.hostname) {
          return true;
        }
        continue;
      }
      let prefixUrl: URL;
      try {
        prefixUrl = new URL(prefix);
      } catch {
        continue;
      }
      if (
        parsed.origin === prefixUrl.origin &&
        parsed.toString().startsWith(prefixUrl.toString())
      ) {
        return true;
      }
    }
    return false;
  }

  public verifyClientId(clientId: string): boolean {
    const config = this.getConfig();
    return safeEqualUtf8(clientId, config.clientId);
  }

  public verifyClient(clientId: string, clientSecret: string): boolean {
    const config = this.getConfig();
    if (!safeEqualUtf8(clientId, config.clientId)) return false;
    const computed = hashSecret(clientSecret, config.clientSecretSalt);
    return safeEqualHex(computed, config.clientSecretHash);
  }

  public verifyPassphrase(passphrase: string): boolean {
    const config = this.getConfig();
    const computed = hashSecret(passphrase, config.passphraseSalt);
    return safeEqualHex(computed, config.passphraseHash);
  }

  public isRateLimited(ip: string, nowMs = Date.now()): boolean {
    const attempts = (this.failureAttempts.get(ip) ?? []).filter(
      (t) => nowMs - t < RATE_LIMIT_WINDOW_MS,
    );
    this.failureAttempts.set(ip, attempts);
    return attempts.length >= RATE_LIMIT_MAX_FAILURES;
  }

  public recordAuthFailure(ip: string, nowMs = Date.now()): void {
    const attempts = (this.failureAttempts.get(ip) ?? []).filter(
      (t) => nowMs - t < RATE_LIMIT_WINDOW_MS,
    );
    attempts.push(nowMs);
    this.failureAttempts.set(ip, attempts);
  }

  public clearAuthFailures(ip: string): void {
    this.failureAttempts.delete(ip);
  }

  private pruneEphemeral(nowMs: number): void {
    for (const [k, v] of this.pendingAuths.entries()) {
      if (v.expiresAt <= nowMs) this.pendingAuths.delete(k);
    }
    for (const [k, v] of this.authCodes.entries()) {
      if (v.expiresAt <= nowMs) this.authCodes.delete(k);
    }
  }

  public createPendingAuth(params: {
    clientId: string;
    redirectUri: string;
    state?: string;
    scope?: string;
    codeChallenge?: string;
    codeChallengeMethod?: string;
    resource?: string;
  }): PendingAuthRequest {
    const nowMs = Date.now();
    this.pruneEphemeral(nowMs);
    const reqId = randomBytes(24).toString("base64url");
    const pending: PendingAuthRequest = {
      reqId,
      clientId: params.clientId,
      redirectUri: params.redirectUri,
      state: params.state,
      scope: params.scope?.trim() || DEFAULT_SCOPE,
      codeChallenge: params.codeChallenge,
      codeChallengeMethod: params.codeChallengeMethod,
      resource: params.resource,
      expiresAt: nowMs + PENDING_AUTH_TTL_MS,
    };
    this.pendingAuths.set(reqId, pending);
    return pending;
  }

  public getPendingAuth(reqId: string): PendingAuthRequest | null {
    const nowMs = Date.now();
    this.pruneEphemeral(nowMs);
    return this.pendingAuths.get(reqId) ?? null;
  }

  public consumePendingAuth(reqId: string): PendingAuthRequest | null {
    const pending = this.getPendingAuth(reqId);
    if (!pending) return null;
    this.pendingAuths.delete(reqId);
    return pending;
  }

  public issueAuthorizationCode(pending: PendingAuthRequest): string {
    const nowMs = Date.now();
    this.pruneEphemeral(nowMs);
    const code = randomBytes(32).toString("base64url");
    this.authCodes.set(code, {
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      scope: pending.scope,
      codeChallenge: pending.codeChallenge,
      resource: pending.resource,
      expiresAt: nowMs + AUTH_CODE_TTL_MS,
    });
    return code;
  }

  private verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
    if (!codeVerifier) return false;
    const computed = sha256Base64Url(codeVerifier);
    return safeEqualUtf8(computed, codeChallenge);
  }

  private mintTokenPair(
    config: PersistedOAuthConfig,
    clientId: string,
    scope: string,
    nowMs: number,
  ) {
    const accessToken = randomBytes(32).toString("base64url");
    const refreshToken = randomBytes(32).toString("base64url");
    const accessExpiresAt = nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000;
    const refreshExpiresAt = nowMs + REFRESH_TOKEN_TTL_MS;

    config.accessTokens.push({
      tokenHash: sha256Hex(accessToken),
      clientId,
      scope,
      expiresAt: accessExpiresAt,
    });
    config.refreshTokens.push({
      tokenHash: sha256Hex(refreshToken),
      clientId,
      scope,
      expiresAt: refreshExpiresAt,
    });

    return {
      access_token: accessToken,
      token_type: "Bearer" as const,
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      scope,
    };
  }

  public exchangeAuthorizationCode(params: {
    clientId: string;
    code: string;
    redirectUri?: string;
    codeVerifier?: string;
  }) {
    const nowMs = Date.now();
    this.pruneEphemeral(nowMs);
    const record = this.authCodes.get(params.code);
    if (!record) {
      throw new OAuthError("invalid_grant", "Authorization code is invalid or expired.");
    }
    this.authCodes.delete(params.code);

    if (!safeEqualUtf8(record.clientId, params.clientId)) {
      throw new OAuthError("invalid_grant", "Authorization code was not issued to this client.");
    }
    if (params.redirectUri !== undefined && params.redirectUri !== record.redirectUri) {
      throw new OAuthError("invalid_grant", "redirect_uri does not match authorization request.");
    }
    if (record.codeChallenge) {
      if (!params.codeVerifier || !this.verifyPkceS256(params.codeVerifier, record.codeChallenge)) {
        throw new OAuthError("invalid_grant", "Invalid PKCE code_verifier.");
      }
    }

    const config = this.getConfig();
    const pair = this.mintTokenPair(config, record.clientId, record.scope, nowMs);
    this.saveConfig(config);
    return pair;
  }

  public exchangeRefreshToken(params: {
    clientId: string;
    refreshToken: string;
    scope?: string;
  }) {
    const nowMs = Date.now();
    const config = this.getConfig();
    const hash = sha256Hex(params.refreshToken);
    const idx = config.refreshTokens.findIndex(
      (t) => safeEqualHex(t.tokenHash, hash) && safeEqualUtf8(t.clientId, params.clientId),
    );
    if (idx < 0) {
      throw new OAuthError("invalid_grant", "Refresh token is invalid or expired.");
    }
    const existing = config.refreshTokens[idx]!;
    if (existing.expiresAt <= nowMs) {
      config.refreshTokens.splice(idx, 1);
      this.saveConfig(config);
      throw new OAuthError("invalid_grant", "Refresh token is expired.");
    }

    // Rotate refresh token on each use.
    config.refreshTokens.splice(idx, 1);
    const pair = this.mintTokenPair(config, existing.clientId, params.scope || existing.scope, nowMs);
    this.saveConfig(config);
    return pair;
  }

  public verifyBearerToken(token: string): VerifiedTokenInfo | null {
    if (!token) return null;
    const nowMs = Date.now();
    const config = this.getConfig();
    const hash = sha256Hex(token);
    const found = config.accessTokens.find((t) => safeEqualHex(t.tokenHash, hash));
    if (!found || found.expiresAt <= nowMs) return null;
    return {
      token,
      clientId: found.clientId,
      scopes: found.scope.split(/\s+/).filter(Boolean),
      expiresAt: found.expiresAt,
    };
  }

  public revokeToken(token: string, clientId: string): void {
    if (!token) return;
    const config = this.getConfig();
    const hash = sha256Hex(token);
    const prevA = config.accessTokens.length;
    const prevR = config.refreshTokens.length;
    config.accessTokens = config.accessTokens.filter(
      (t) => !(safeEqualHex(t.tokenHash, hash) && safeEqualUtf8(t.clientId, clientId)),
    );
    config.refreshTokens = config.refreshTokens.filter(
      (t) => !(safeEqualHex(t.tokenHash, hash) && safeEqualUtf8(t.clientId, clientId)),
    );
    if (config.accessTokens.length !== prevA || config.refreshTokens.length !== prevR) {
      this.saveConfig(config);
    }
  }
}
