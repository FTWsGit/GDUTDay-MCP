import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGdutMcpServer } from "../src/server.js";
import { GdutService } from "../src/service/gdut-service.js";

describe("MCP server registration", () => {
  let dataDir: string;
  let client: Client;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "gdut-mcp-srv-"));
    const service = new GdutService({ dataDir });
    const server = createGdutMcpServer(service);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("exposes server instructions, 7 concise planning tools, and handles get_auth_status", async () => {
    const instructions = client.getInstructions() ?? "";
    expect(instructions).toContain("UTC+8");
    expect(instructions).toContain("Monday");
    expect(instructions).toContain("week > date > start_date/end_date > range");
    expect(instructions).toContain("sections > time_range");

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "get_auth_status",
      "get_class_schedule",
      "get_exams",
      "get_free_classrooms",
      "get_grades",
      "get_my_schedule",
      "search_classes",
    ]);

    for (const tool of listed.tools) {
      expect((tool.description ?? "").length).toBeLessThan(120);
    }

    const res = await client.callTool({ name: "get_auth_status", arguments: {} });
    const content = res.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0]!.text) as { loggedIn: boolean };
    expect(parsed.loggedIn).toBe(false);
  });
});
