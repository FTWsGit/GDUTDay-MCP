import { GdutError } from "../errors.js";
import type {
  FreeRoomBuilding,
  RoomOccupancy,
  RoomRosterEntry,
  RoomUsageResult,
} from "../domain/models.js";
import type { CookieJar } from "./cookies.js";
import { PRODUCTION_HOSTS, type GdutHosts } from "./endpoints.js";
import { browserNavigationHeaders } from "./headers.js";
import { fetchWithCookies, intField, requireJsonObject, strField } from "./http.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ROOM_CODE_RE = /qk-(\d{9})-/;

export function parseBuildingsJson(body: string): FreeRoomBuilding[] {
  const json = requireJsonObject(body, "教学楼列表");
  const code = intField(json, "code");
  if (code !== null && code !== 0) {
    throw new GdutError("PARSE", `教学楼列表接口异常 (code=${code}): ${strField(json, "message")}`);
  }
  const data = json.data;
  if (!Array.isArray(data)) return [];
  const out: FreeRoomBuilding[] = [];
  for (const el of data) {
    if (!el || typeof el !== "object" || Array.isArray(el)) continue;
    const obj = el as Record<string, unknown>;
    const bCode = strField(obj, "jzwdm").trim();
    if (!bCode) continue;
    out.push({
      code: bCode,
      name: strField(obj, "jzwmc").trim(),
      campusCode: strField(obj, "szxqdm").trim(),
      campusName: strField(obj, "xqmc").trim(),
    });
  }
  return out;
}

/**
 * Parses `/free-class-room/classroom/<jzwdm>` HTML roster page.
 * Returns ALL rooms in the building (including all-day free rooms omitted by `classroomUsedData`).
 */
export function parseRoomRosterHtml(html: string): RoomRosterEntry[] {
  const byCode = new Map<string, string>();
  const byName = new Set<string>();
  const entries: RoomRosterEntry[] = [];

  for (const segment of html.split(`<th class="js">`)) {
    const ltIdx = segment.indexOf("<");
    const name = (ltIdx >= 0 ? segment.slice(0, ltIdx) : segment).trim();
    if (!name || name === "教室") continue;
    const code = ROOM_CODE_RE.exec(segment)?.[1] ?? "";
    if (code && byCode.has(code)) continue;
    if (!code && byName.has(name)) continue;
    if (code) byCode.set(code, name);
    byName.add(name);
    entries.push({ code, name });
  }
  return entries;
}

export function parseRoomUsageJson(
  body: string,
  rosterCodeToName?: ReadonlyMap<string, string>,
): RoomUsageResult {
  const json = requireJsonObject(body, "教室占用");
  const code = intField(json, "code");
  if (code !== null && code !== 0) {
    throw new GdutError("PARSE", `教室占用接口异常 (code=${code}): ${strField(json, "message")}`);
  }
  const data = json.data;
  if (!Array.isArray(data)) return { rows: [], unassigned: [] };

  const assigned: RoomOccupancy[] = [];
  const unassignedRaw: RoomOccupancy[] = [];
  const codeToName = new Map<string, string>();

  for (const el of data) {
    if (!el || typeof el !== "object" || Array.isArray(el)) continue;
    const obj = el as Record<string, unknown>;
    const rawSytype = strField(obj, "sytype").trim();
    const row: RoomOccupancy = {
      room: strField(obj, "jxcdmc").trim(),
      roomCode: strField(obj, "jxcddm").trim(),
      courseName: strField(obj, "kcmc").trim(),
      teacher: strField(obj, "teaxms").trim(),
      teachingClass: strField(obj, "jxbmc").trim(),
      sectionCode: strField(obj, "jcdm").trim(),
      dayOfWeek: intField(obj, "xq"),
      week: intField(obj, "zc"),
      termCode: strField(obj, "xnxqdm").trim(),
      attendees: intField(obj, "rs"),
      capacity: intField(obj, "pkrs"),
      usageType: rawSytype === "1" ? "CLASS" : rawSytype === "2" ? "BORROWED" : "UNKNOWN",
      summary: strField(obj, "sknrjj").trim(),
      teachingLink: strField(obj, "jxhjmc").trim(),
    };
    if (row.room) {
      if (row.roomCode && !codeToName.has(row.roomCode)) {
        codeToName.set(row.roomCode, row.room);
      }
      assigned.push(row);
    } else {
      unassignedRaw.push(row);
    }
  }

  const unassigned: RoomOccupancy[] = [];
  for (const row of unassignedRaw) {
    const resolved =
      (row.roomCode ? codeToName.get(row.roomCode) : undefined) ??
      (row.roomCode && rosterCodeToName ? rosterCodeToName.get(row.roomCode) : undefined);
    if (resolved) {
      assigned.push({ ...row, room: resolved });
    } else {
      unassigned.push(row);
    }
  }

  return { rows: assigned, unassigned };
}

export class FreeClassroomClient {
  constructor(
    public readonly jar: CookieJar,
    private readonly hosts: GdutHosts = PRODUCTION_HOSTS,
  ) {}

  public async fetchBuildings(): Promise<FreeRoomBuilding[]> {
    const url = `${this.hosts.jwcwxFreeRoomBuildings}?jwCode=`;
    const body = await this.get(url, "教学楼列表");
    return parseBuildingsJson(body);
  }

  public async fetchRoomRoster(buildingCode: string): Promise<RoomRosterEntry[]> {
    if (!buildingCode.trim()) throw new GdutError("PARSE", "教学楼代码不能为空");
    const url = `${this.hosts.jwcwxFreeRoomRoster}/${encodeURIComponent(buildingCode.trim())}?jwCode=`;
    const body = await this.get(url, "教室名册");
    return parseRoomRosterHtml(body);
  }

  public async fetchRoomUsage(
    buildingCode: string,
    date: string,
    rosterCodeToName?: ReadonlyMap<string, string>,
  ): Promise<RoomUsageResult> {
    if (!buildingCode.trim()) throw new GdutError("PARSE", "教学楼代码不能为空");
    if (!DATE_RE.test(date)) throw new GdutError("PARSE", `日期格式必须为 YYYY-MM-DD: ${date}`);
    const url = new URL(this.hosts.jwcwxFreeRoomUsedData);
    url.searchParams.set("jwCode", "");
    url.searchParams.set("jzwdm", buildingCode.trim());
    url.searchParams.set("rq", date);
    const body = await this.get(url.toString(), "教室占用");
    return parseRoomUsageJson(body, rosterCodeToName);
  }

  private async get(url: string, what: string): Promise<string> {
    const resp = await fetchWithCookies(this.jar, url, {
      headers: browserNavigationHeaders(`${this.hosts.jwcwxBase}/`, "same-origin"),
    });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location") ?? "";
      await resp.arrayBuffer().catch(() => undefined);
      const locLower = loc.toLowerCase();
      if (locLower.includes("/login") || locLower.includes("openid") || locLower.includes("authserver")) {
        throw new GdutError("SESSION_EXPIRED", `请求${what}会话已过期`, { detail: loc });
      }
      throw new GdutError("HTTP", `请求${what}被意外重定向 (${resp.status})`, {
        statusCode: resp.status,
        detail: loc,
      });
    }
    if (resp.status === 401) {
      await resp.arrayBuffer().catch(() => undefined);
      throw new GdutError("SESSION_EXPIRED", `请求${what}返回 401`);
    }
    if (resp.status !== 200) {
      await resp.arrayBuffer().catch(() => undefined);
      throw new GdutError("HTTP", `请求${what}失败 (HTTP ${resp.status})`, { statusCode: resp.status });
    }
    return resp.text();
  }
}
