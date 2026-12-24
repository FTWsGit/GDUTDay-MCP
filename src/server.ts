import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { GdutError } from "./errors.js";
import type { GdutService } from "./service/gdut-service.js";

function ok(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

function fail(err: unknown) {
  if (err instanceof GdutError) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify(err.toPublicJson()) }],
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ code: "INTERNAL", message }) }],
  };
}

async function runTool(fn: () => Promise<unknown>) {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

export function createGdutMcpServer(service: GdutService): McpServer {
  const server = new McpServer({
    name: "gdutday-mcp",
    version: "0.1.0",
  });

  server.tool(
    "get_my_schedule",
    "Get your GDUT course schedule mapped to real dates and clock times.",
    {
      range: z
        .enum(["today", "tomorrow", "this_week", "next_week"])
        .optional()
        .describe("Relative range (default: this_week)."),
      date: z.string().optional().describe("Specific date (YYYY-MM-DD, today, tomorrow)."),
      start_date: z.string().optional().describe("Range start date (YYYY-MM-DD)."),
      end_date: z.string().optional().describe("Range end date (YYYY-MM-DD)."),
      week: z.number().int().min(1).max(25).optional().describe("Semester week number."),
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getMySchedule(args)),
  );

  server.tool(
    "search_classes",
    "Search GDUT class codes (bjdm) by keyword, college, or grade.",
    {
      query: z.string().optional().describe("Keyword matching class name or code."),
      college: z.string().optional().describe("College name or code."),
      grade: z.string().optional().describe("Entry year (e.g. 2025 or 25)."),
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601)."),
      limit: z.number().int().min(1).max(100).optional().describe("Max results (default: 20)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.searchClasses(args)),
  );

  server.tool(
    "get_class_schedule",
    "Get a specific class's GDUT schedule mapped to real dates and clock times.",
    {
      class_code: z.string().min(1).describe("Class code (bjdm) from search_classes."),
      range: z
        .enum(["today", "tomorrow", "this_week", "next_week"])
        .optional()
        .describe("Relative range (default: this_week)."),
      date: z.string().optional().describe("Specific date (YYYY-MM-DD, today, tomorrow)."),
      start_date: z.string().optional().describe("Range start date (YYYY-MM-DD)."),
      end_date: z.string().optional().describe("Range end date (YYYY-MM-DD)."),
      week: z.number().int().min(1).max(25).optional().describe("Semester week number."),
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getClassSchedule(args)),
  );

  server.tool(
    "get_exams",
    "Get GDUT exam arrangements with countdown days, venues, and campus hint.",
    {
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getExams(args)),
  );

  server.tool(
    "get_grades",
    "Get GDUT course grades, credits, and weighted GPA summaries.",
    {
      term: z.string().optional().describe("Term code (omit for all terms)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getGrades(args)),
  );

  server.tool(
    "get_free_classrooms",
    "List free rooms in a building (including all-day free rooms) or view a room's daily occupancy.",
    {
      building: z.string().min(1).describe("Building name or code (e.g. 教3, 综合楼)."),
      date: z.string().optional().describe("Date (YYYY-MM-DD, today, tomorrow; default: today)."),
      campus: z.string().optional().describe("Optional campus filter (e.g. 大学城, 龙洞)."),
      room: z.string().optional().describe("Optional room name substring filter (e.g. 教3-101, 大厅, 会客室)."),
      sections: z.string().optional().describe("Optional section filter (e.g. 1,2 or 3-4 or 0102)."),
      time_range: z.string().optional().describe("Optional clock filter: 'now' or 'HH:mm-HH:mm'."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getFreeClassrooms(args)),
  );

  server.tool(
    "get_auth_status",
    "Check cached GDUT login state, cookie domain summary, and cache stats.",
    {
      probe: z.boolean().optional().describe("Probe jxfw to verify the session live."),
    },
    async (args) => runTool(() => service.getAuthStatus(args.probe ?? false)),
  );

  return server;
}
