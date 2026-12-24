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

const SERVER_INSTRUCTIONS = [
  "GDUT (Guangdong University of Technology) personal planning MCP server.",
  "All relative dates and times ('today', 'tomorrow', 'this_week', 'now') use Asia/Shanghai (UTC+8); weeks start on Monday.",
  "Schedule time-filter precedence: week > date > start_date/end_date > range (default: this_week). Free-room slot precedence: sections > time_range.",
  "Omit term for the current term (get_grades omits term for all terms). Building shorthands like 教2/教二/实2/工2 are auto-expanded and prefer your campus when campus is omitted.",
].join("\n");

export function createGdutMcpServer(service: GdutService): McpServer {
  const server = new McpServer(
    {
      name: "gdutday-mcp",
      version: "0.1.0",
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  server.tool(
    "get_my_schedule",
    "Get your GDUT course schedule with dates and clock times. Priority: week > date > start_date/end_date > range.",
    {
      range: z
        .enum(["today", "tomorrow", "this_week", "next_week"])
        .optional()
        .describe("Relative range in UTC+8, Mon-start (default: this_week)."),
      date: z.string().optional().describe("Specific date (YYYY-MM-DD, today, tomorrow)."),
      start_date: z.string().optional().describe("Range start date (YYYY-MM-DD)."),
      end_date: z.string().optional().describe("Range end date (YYYY-MM-DD)."),
      week: z.number().int().min(1).max(25).optional().describe("Semester week number (1-25)."),
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601; omit for current term)."),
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
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601; omit for current term)."),
      limit: z.number().int().min(1).max(100).optional().describe("Max results (default: 20)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.searchClasses(args)),
  );

  server.tool(
    "get_class_schedule",
    "Get a class schedule with dates and clock times. Priority: week > date > start_date/end_date > range.",
    {
      class_code: z.string().min(1).describe("Class code from search_classes."),
      range: z
        .enum(["today", "tomorrow", "this_week", "next_week"])
        .optional()
        .describe("Relative range in UTC+8, Mon-start (default: this_week)."),
      date: z.string().optional().describe("Specific date (YYYY-MM-DD, today, tomorrow)."),
      start_date: z.string().optional().describe("Range start date (YYYY-MM-DD)."),
      end_date: z.string().optional().describe("Range end date (YYYY-MM-DD)."),
      week: z.number().int().min(1).max(25).optional().describe("Semester week number (1-25)."),
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601; omit for current term)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getClassSchedule(args)),
  );

  server.tool(
    "get_exams",
    "Get GDUT exam arrangements with countdown days, venues, and campus hint.",
    {
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601; omit for current term)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getExams(args)),
  );

  server.tool(
    "get_grades",
    "Get GDUT course grades, credits, and weighted GPA summaries.",
    {
      term: z.string().optional().describe("Term code (e.g. 20261 or 202601; omit for all terms)."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getGrades(args)),
  );

  server.tool(
    "get_free_classrooms",
    "List free rooms in a building (including all-day free) or a room's daily usage. Priority: sections > time_range.",
    {
      building: z
        .string()
        .min(1)
        .describe("Building name, shorthand, or code (e.g. 教2, 教学二号楼(城), 综合楼, 工2)."),
      date: z.string().optional().describe("Date in UTC+8 (YYYY-MM-DD, today, tomorrow; default: today)."),
      campus: z
        .string()
        .optional()
        .describe("Campus filter (e.g. 大学城, 东风路, 龙洞, 番禺, 揭阳; defaults to your campus on tie)."),
      room: z.string().optional().describe("Room name substring filter (e.g. 教2-4, 教3-101, 大厅, 会客室)."),
      sections: z
        .string()
        .optional()
        .describe("Section filter (e.g. 1,2 or 3-4 or 0102); takes precedence over time_range."),
      time_range: z.string().optional().describe("Clock filter in UTC+8: 'now' or 'HH:mm-HH:mm'."),
      force_refresh: z.boolean().optional().describe("Bypass local cache."),
    },
    async (args) => runTool(() => service.getFreeClassrooms(args)),
  );

  server.tool(
    "get_auth_status",
    "Check cached GDUT login state, cookie domain summary, and cache stats.",
    {
      probe: z.boolean().optional().describe("Live-probe GDUT academic system (jxfw) to verify session validity."),
    },
    async (args) => runTool(() => service.getAuthStatus(args.probe ?? false)),
  );

  return server;
}
