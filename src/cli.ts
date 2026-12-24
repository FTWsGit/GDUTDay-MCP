import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createInterface } from "node:readline";
import { parseCampus } from "./domain/models.js";
import { GdutError } from "./errors.js";
import { startHttpServer } from "./http/http-server.js";
import { initOAuthConfig } from "./http/oauth.js";
import { createGdutMcpServer } from "./server.js";
import { GdutService } from "./service/gdut-service.js";

function printHelp(): void {
  process.stdout.write(
    [
      "gdutday-mcp — GDUT personal planning MCP server",
      "",
      "Usage:",
      "  gdutday-mcp                          Start MCP server over stdio",
      "  gdutday-mcp serve                    Start MCP server over stdio",
      "  gdutday-mcp serve --http [options]   Start stateless Streamable HTTP MCP server",
      "    --host <addr>                      Bind address (default: 127.0.0.1)",
      "    --port <num>                       Bind port (default: 3000 or $PORT)",
      "    --public-url <url>                 Public HTTPS base URL (default: OAuth issuer)",
      "    --no-auth                          Disable OAuth (loopback only)",
      "  gdutday-mcp oauth-init [options]     Initialize single-user OAuth 2.1 config",
      "    --issuer <url>                     Public base URL (e.g. https://example.com)",
      "    --passphrase <secret>              Approval passphrase (random if omitted)",
      "    --allow-redirect-prefix <url>      Extra allowed redirect URI prefix (repeatable)",
      "  gdutday-mcp login [options]          Sign in via unified auth and cache session",
      "    --no-save-credentials              Do not persist password locally",
      "    --campus <name>                    Default campus (e.g. 大学城校区)",
      "  gdutday-mcp status [--probe]         Show login and cache status",
      "  gdutday-mcp logout [--all]           Clear session (--all removes credentials & cache)",
      "  gdutday-mcp help                     Show this help",
      "",
    ].join("\n"),
  );
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function getFlagValues(args: string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && i + 1 < args.length) {
      out.push(args[i + 1]!);
      i++;
    }
  }
  return out;
}

async function promptLine(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.question(prompt, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

async function promptHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return promptLine(prompt);
  }
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let value = "";
    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
    };
    const onData = (ch: string) => {
      if (ch === "\r" || ch === "\n" || ch === "\u0004") {
        cleanup();
        process.stderr.write("\n");
        resolve(value);
      } else if (ch === "\u0003") {
        cleanup();
        process.stderr.write("\n");
        reject(new Error("Cancelled"));
      } else if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function cmdLogin(service: GdutService, args: string[]): Promise<void> {
  const saveCredentials = !args.includes("--no-save-credentials");
  const campusArg = getFlagValue(args, "--campus");
  const campus = campusArg ? parseCampus(campusArg) : undefined;

  const studentId =
    process.env.GDUT_STUDENT_ID?.trim() || (await promptLine("GDUT Student ID: "));
  const password =
    process.env.GDUT_PASSWORD || (await promptHidden("Unified Auth Password: "));

  const session = await service.login(studentId, password, { saveCredentials, campus });
  process.stdout.write(
    `Logged in as ${session.studentId} (${session.userType}). Session saved to ${service.paths.dataDir}\n`,
  );
  if (saveCredentials) {
    process.stdout.write("Credentials saved locally for silent session refresh.\n");
  }
}

async function cmdStatus(service: GdutService, args: string[]): Promise<void> {
  const probe = args.includes("--probe");
  const status = await service.getAuthStatus(probe);
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
}

function cmdLogout(service: GdutService, args: string[]): void {
  const all = args.includes("--all");
  service.logout(all);
  process.stdout.write(
    all
      ? "Cleared cached session, saved credentials, and cache.\n"
      : "Cleared cached session.\n",
  );
}

function cmdOAuthInit(service: GdutService, args: string[]): void {
  const issuer = getFlagValue(args, "--issuer") || process.env.GDUT_MCP_PUBLIC_URL?.trim();
  if (!issuer) {
    throw new Error('Missing --issuer <url>. Example: gdutday-mcp oauth-init --issuer https://example.com');
  }
  const passphrase = getFlagValue(args, "--passphrase") || process.env.GDUT_OAUTH_PASSPHRASE;
  const extraRedirectPrefixes = getFlagValues(args, "--allow-redirect-prefix");

  const result = initOAuthConfig(service.paths, {
    issuer,
    passphrase,
    extraRedirectPrefixes,
  });

  process.stdout.write(
    [
      "Initialized single-user OAuth 2.1 configuration:",
      `  MCP Server URL:     ${result.resourceUrl}`,
      `  Issuer:             ${result.issuer}`,
      `  Client ID:          ${result.clientId}`,
      `  Client Secret:      ${result.clientSecret}`,
      `  Approve Passphrase: ${result.passphrase}`,
      `  Config File:        ${result.oauthFile}`,
      "",
      "Save these values now — Client Secret and Approve Passphrase are stored hashed and cannot be recovered.",
      "",
    ].join("\n"),
  );
}

async function cmdServeHttp(service: GdutService, args: string[]): Promise<void> {
  const host = getFlagValue(args, "--host") || "127.0.0.1";
  const portRaw = getFlagValue(args, "--port") || process.env.PORT || "3000";
  const port = Number.parseInt(portRaw, 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${portRaw}`);
  }
  const publicUrl = getFlagValue(args, "--public-url") || process.env.GDUT_MCP_PUBLIC_URL;
  const noAuth = args.includes("--no-auth");

  const started = await startHttpServer(service, {
    host,
    port,
    publicUrl,
    noAuth,
  });

  process.stderr.write(
    `gdutday-mcp listening on ${started.url} (public: ${started.publicBaseUrl}${started.mcpPath}, auth: ${noAuth ? "disabled" : "oauth2.1"})\n`,
  );

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      process.stderr.write("Shutting down gdutday-mcp HTTP server...\n");
      void started.close().finally(() => resolve());
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const service = new GdutService();

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
    return;
  }
  if (cmd === "oauth-init") {
    cmdOAuthInit(service, argv.slice(1));
    return;
  }
  if (cmd === "login") {
    await cmdLogin(service, argv.slice(1));
    return;
  }
  if (cmd === "status") {
    await cmdStatus(service, argv.slice(1));
    return;
  }
  if (cmd === "logout") {
    cmdLogout(service, argv.slice(1));
    return;
  }
  if (cmd === "serve" && argv.slice(1).includes("--http")) {
    await cmdServeHttp(service, argv.slice(1));
    return;
  }
  if (cmd && cmd !== "serve") {
    process.stderr.write(`Unknown command: ${cmd}\nRun "gdutday-mcp help" for usage.\n`);
    process.exitCode = 1;
    return;
  }

  // Stdio MCP server: stdout is strictly reserved for JSON-RPC messages.
  const server = createGdutMcpServer(service);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  if (err instanceof GdutError) {
    process.stderr.write(`[${err.code}] ${err.message}\n`);
  } else {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  }
  process.exitCode = 1;
});
