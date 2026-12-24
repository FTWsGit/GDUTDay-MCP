import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createInterface } from "node:readline";
import { parseCampus } from "./domain/models.js";
import { GdutError } from "./errors.js";
import { createGdutMcpServer } from "./server.js";
import { GdutService } from "./service/gdut-service.js";

function printHelp(): void {
  process.stdout.write(
    [
      "gdutday-mcp — GDUT personal planning MCP server",
      "",
      "Usage:",
      "  gdutday-mcp                    Start MCP server over stdio",
      "  gdutday-mcp serve              Start MCP server over stdio",
      "  gdutday-mcp login [options]    Sign in via unified auth and cache session",
      "    --no-save-credentials        Do not persist password locally",
      "    --campus <name>              Default campus (e.g. 大学城校区)",
      "  gdutday-mcp status [--probe]   Show login and cache status",
      "  gdutday-mcp logout [--all]     Clear session (--all removes credentials & cache)",
      "  gdutday-mcp help               Show this help",
      "",
    ].join("\n"),
  );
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
  const campusIdx = args.indexOf("--campus");
  const campusArg = campusIdx >= 0 ? args[campusIdx + 1] : undefined;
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

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const service = new GdutService();

  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    printHelp();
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
