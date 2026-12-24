import * as cheerio from "cheerio";
import { GdutError } from "../errors.js";
import {
  type ClassOption,
  type ClassWeekDate,
  type Course,
  type Exam,
  type Grade,
  type Term,
  parseCampus,
  parseExamTimeRange,
  parseGradeDouble,
  parseGradeScore,
  parseTerm,
  parseWeeks,
  sortTermsDesc,
  summarizeGrades,
} from "../domain/models.js";
import {
  type RawScheduleRow,
  normalizeClassroom,
  normalizeCourses,
  normalizeMultiValue,
  parseDateLenient,
} from "../domain/normalizer.js";
import type { CookieJar } from "./cookies.js";
import { PRODUCTION_HOSTS, type GdutHosts } from "./endpoints.js";
import { FormFields } from "./form.js";
import { browserNavigationHeaders, browserXhrHeaders, originOf } from "./headers.js";
import {
  fetchWithCookies,
  HtmlResponseClassifier,
  intField,
  looksLikeHtml,
  requireJsonObject,
  rowsOf,
  snippet,
  strField,
  totalOf,
} from "./http.js";
import { decodeHtmlEntities, extractArrayAfter } from "./json-extractor.js";

export interface TermListResult {
  terms: Term[];
  current: Term | null;
  names: Record<string, string>;
}

export interface ScheduleFetchResult {
  courses: Course[];
  endpoint: "getDataList" | "xsAllKbList" | "getKbRq" | "classXsAllKbList";
  pagesFetched: number;
  warnings: string[];
  classWeekDates?: ClassWeekDate[];
  truncated: boolean;
}

export interface ExamFetchResult {
  exams: Exam[];
  campusHint: ReturnType<typeof parseCampus>;
  total: number;
  dropped: number;
}

export interface GradeFetchResult {
  grades: Grade[];
  summaries: ReturnType<typeof summarizeGrades>;
  total: number;
  dropped: number;
  warnings: string[];
  truncated: boolean;
}

export interface ClassCascadeMeta {
  colleges: ClassOption[];
  grades: ClassOption[];
  majors: ClassOption[];
}

export const LABOR_EDUCATION_COURSE = "劳动教育";

export function parseTermListHtml(html: string): TermListResult {
  if (
    HtmlResponseClassifier.isLoginPage(html) ||
    (html.toLowerCase().includes("authserver") && html.toLowerCase().includes("<form"))
  ) {
    throw new GdutError("SESSION_EXPIRED", "获取学期列表时会话已过期");
  }
  const termsMap = new Map<string, Term>();
  const names: Record<string, string> = {};
  let current: Term | null = null;

  const optRe = /<option\b([^>]*)>([^<]*)<\/option>/gi;
  const valRe = /value\s*=\s*['"]?\s*(\d{5,6})\s*['"]?/i;
  const selRe = /\bselected\b/i;

  for (const m of html.matchAll(optRe)) {
    const attrs = m[1] ?? "";
    const text = (m[2] ?? "").trim();
    const rawVal = valRe.exec(attrs)?.[1];
    if (!rawVal) continue;
    const term = parseTerm(rawVal);
    if (!term || term.year < 2000 || term.year > 2100) continue;
    if (!termsMap.has(term.shortCode)) {
      termsMap.set(term.shortCode, term);
    }
    if (text && !names[term.shortCode]) {
      names[term.shortCode] = text;
    }
    if (!current && selRe.test(attrs)) {
      current = term;
    }
  }

  if (termsMap.size === 0) {
    throw new GdutError("PARSE", "未在学期列表页解析到任何学期", { detail: snippet(html, 250) });
  }
  const terms = sortTermsDesc(Array.from(termsMap.values()));
  return { terms, current: current ?? terms[0] ?? null, names };
}

function rowFromAllKbList(row: Record<string, unknown>): RawScheduleRow | null {
  const courseName = strField(row, "kcmc").trim();
  if (!courseName) return null;
  const dayOfWeek = intField(row, "xq");
  if (!dayOfWeek) return null;
  return {
    courseName,
    courseCode: strField(row, "kcrwdm").trim() || strField(row, "kcbh").trim(),
    teachingClass: normalizeMultiValue(strField(row, "jxbmc")),
    classroom: normalizeMultiValue(normalizeClassroom(strField(row, "jxcdmcs"))),
    teacher: normalizeMultiValue(strField(row, "teaxms")),
    dayOfWeek,
    sectionsRaw: strField(row, "jcdm2"),
    sectionsPaired: false,
    weeks: parseWeeks(strField(row, "zcs")),
    description: decodeHtmlEntities(strField(row, "sknrjj") || strField(row, "kcnrjj")),
    classDate: null,
  };
}

export function parseAllKbListHtml(html: string): RawScheduleRow[] {
  if (HtmlResponseClassifier.isAccessDeniedPage(html)) {
    throw new GdutError("ACCESS_DENIED", "教务系统拒绝访问课表页面 (非法访问)");
  }
  if (looksLikeHtml(html) && html.toLowerCase().includes("authserver") && html.toLowerCase().includes("pwdencryptsalt")) {
    throw new GdutError("SESSION_EXPIRED", "请求课表时会话已过期");
  }
  if (!html.includes("var kbxx")) {
    throw new GdutError("PARSE", "课表页面缺少 var kbxx 数据", { detail: snippet(html, 250) });
  }
  const arr = extractArrayAfter(html, "var kbxx");
  if (!arr) {
    throw new GdutError("PARSE", "无法解析 var kbxx JSON 数组", { detail: snippet(html, 250) });
  }
  const rows: RawScheduleRow[] = [];
  for (const el of arr) {
    if (el && typeof el === "object" && !Array.isArray(el)) {
      const r = rowFromAllKbList(el as Record<string, unknown>);
      if (r) rows.push(r);
    }
  }
  return rows;
}

export function parseDataListPageJson(body: string): {
  rows: RawScheduleRow[];
  total: number;
  rawRowCount: number;
} {
  const obj = requireJsonObject(body, "课表 (getDataList)");
  const rawRows = rowsOf(obj);
  const rows: RawScheduleRow[] = [];
  for (const row of rawRows) {
    const courseName = strField(row, "kcmc").trim();
    if (!courseName) continue;
    const dayOfWeek = intField(row, "xq");
    if (!dayOfWeek) continue;
    rows.push({
      courseName,
      courseCode: strField(row, "kcbh").trim(),
      teachingClass: normalizeMultiValue(strField(row, "jxbmc")),
      classroom: normalizeClassroom(strField(row, "jxcdmc")),
      teacher: normalizeMultiValue(strField(row, "teaxms")),
      dayOfWeek,
      sectionsRaw: strField(row, "jcdm"),
      sectionsPaired: true,
      weeks: parseWeeks(strField(row, "zc")),
      description: decodeHtmlEntities(strField(row, "sknrjj")),
      classDate: parseDateLenient(strField(row, "pkrq")),
      studentCount: (() => {
        const n = intField(row, "pkrs");
        return n && n > 0 ? n : undefined;
      })(),
    });
  }
  return { rows, total: totalOf(obj), rawRowCount: rawRows.length };
}

export function parseClassGetKbRqJson(body: string): {
  rows: RawScheduleRow[];
  weekDates: ClassWeekDate[];
} {
  if (HtmlResponseClassifier.isAccessDeniedPage(body)) {
    throw new GdutError("ACCESS_DENIED", "教务系统拒绝访问班级课表 (非法访问)");
  }
  if (looksLikeHtml(body)) {
    throw HtmlResponseClassifier.classifyUnexpectedHtml(body, "班级课表 (getKbRq)");
  }
  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch (cause) {
    throw new GdutError("PARSE", "班级课表 (getKbRq) JSON 解析失败", {
      detail: snippet(body, 250),
      cause,
    });
  }
  if (!Array.isArray(root)) {
    throw new GdutError("PARSE", "班级课表 (getKbRq) 期望返回数组 [课表, 周日期]", {
      detail: snippet(body, 250),
    });
  }
  const schedRaw = Array.isArray(root[0]) ? root[0] : [];
  const weekRaw = Array.isArray(root[1]) ? root[1] : [];

  const rows: RawScheduleRow[] = [];
  for (const el of schedRaw) {
    if (!el || typeof el !== "object" || Array.isArray(el)) continue;
    const row = el as Record<string, unknown>;
    const courseName = strField(row, "kcmc").trim();
    if (!courseName) continue;
    const dayOfWeek = intField(row, "xq");
    if (!dayOfWeek) continue;
    const classDate = parseDateLenient(strField(row, "pkrq")) ?? parseDateLenient(strField(row, "pkrs"));
    rows.push({
      courseName,
      courseCode: strField(row, "kcbh").trim() || strField(row, "kcdm").trim(),
      teachingClass: normalizeMultiValue(strField(row, "jxbmc")),
      classroom: normalizeClassroom(strField(row, "jxcdmc")),
      teacher: normalizeMultiValue(strField(row, "teaxms")),
      dayOfWeek,
      sectionsRaw: strField(row, "jcdm"),
      sectionsPaired: true,
      weeks: parseWeeks(strField(row, "zc")),
      description: decodeHtmlEntities(strField(row, "sknrjj")),
      classDate,
      studentCount: (() => {
        const n = intField(row, "pkrs");
        return n && n > 0 ? n : undefined;
      })(),
    });
  }

  const weekDates: ClassWeekDate[] = [];
  for (const el of weekRaw) {
    if (!el || typeof el !== "object" || Array.isArray(el)) continue;
    const row = el as Record<string, unknown>;
    const week = intField(row, "xqmc");
    const date = parseDateLenient(strField(row, "rq"));
    if (week !== null && date) {
      weekDates.push({ week, date });
    }
  }

  return { rows, weekDates };
}

export function parseClassCascadeText(body: string): ClassOption[] {
  if (HtmlResponseClassifier.isAccessDeniedPage(body)) {
    throw new GdutError("ACCESS_DENIED", "教务系统拒绝访问班级级联查询 (非法访问)");
  }
  if (looksLikeHtml(body) && HtmlResponseClassifier.isLoginPage(body)) {
    throw new GdutError("SESSION_EXPIRED", "班级级联查询时会话已过期");
  }
  const sep = "^getFind:";
  const idx = body.indexOf(sep);
  if (idx < 0) {
    throw new GdutError("PARSE", "班级级联响应缺少 ^getFind: 分隔符", { detail: snippet(body, 250) });
  }
  const jsonPart = body.slice(idx + sep.length);
  let arr: unknown;
  try {
    arr = JSON.parse(jsonPart);
  } catch (cause) {
    throw new GdutError("PARSE", "班级级联 JSON 解析失败", { detail: snippet(jsonPart, 250), cause });
  }
  if (!Array.isArray(arr)) {
    throw new GdutError("PARSE", "班级级联数据不是数组");
  }
  const options: ClassOption[] = [];
  for (const el of arr) {
    if (!el || typeof el !== "object" || Array.isArray(el)) continue;
    const obj = el as Record<string, unknown>;
    const code = strField(obj, "dm").trim();
    const name = strField(obj, "mc").trim();
    if (code && name) options.push({ code, name });
  }
  return options;
}

export function parseClassCascadeMainHtml(html: string): ClassCascadeMeta & { classes: ClassOption[] } {
  if (HtmlResponseClassifier.isAccessDeniedPage(html)) {
    throw new GdutError("ACCESS_DENIED", "教务系统拒绝访问班级课表主页 (非法访问)");
  }
  if (HtmlResponseClassifier.isLoginPage(html)) {
    throw new GdutError("SESSION_EXPIRED", "访问班级课表主页时会话已过期");
  }
  const $ = cheerio.load(html);
  const readSelect = (id: string, required: boolean): ClassOption[] => {
    const sel = $(`select#${id}`).first();
    if (sel.length === 0) {
      if (required) {
        throw new GdutError("PARSE", `班级课表主页未找到 select#${id}`);
      }
      return [];
    }
    const out: ClassOption[] = [];
    sel.find("option").each((_, el) => {
      const code = ($(el).attr("value") ?? "").trim();
      const name = $(el).text().trim();
      if (code && name) out.push({ code, name });
    });
    return out;
  };
  return {
    colleges: readSelect("xsyxdm", true),
    grades: readSelect("rxnf", true),
    majors: readSelect("zydm", true),
    classes: readSelect("bjdm", false),
  };
}

export function parseExamsJson(body: string, term: Term): ExamFetchResult {
  const obj = requireJsonObject(body, "考试安排");
  const rawRows = rowsOf(obj);
  const exams: Exam[] = [];
  const campusVotes = new Map<string, number>();
  let dropped = 0;

  for (const row of rawRows) {
    const date = parseDateLenient(strField(row, "ksrq"));
    const courseName = strField(row, "kcmc").trim();
    if (!date || !courseName) {
      dropped++;
      continue;
    }
    const campus = parseCampus(strField(row, "xqmc"));
    if (campus !== "UNKNOWN") {
      campusVotes.set(campus, (campusVotes.get(campus) ?? 0) + 1);
    }
    const { startTime, endTime } = parseExamTimeRange(strField(row, "kssj"));
    exams.push({
      termShortCode: term.shortCode,
      courseName,
      courseCode: strField(row, "kcbh").trim(),
      date,
      startTime,
      endTime,
      classroom: normalizeClassroom(strField(row, "kscdmc")),
      campus,
      category: strField(row, "kslbmc").trim(),
      arrangementType: strField(row, "ksaplxmc").trim(),
    });
  }

  exams.sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? "").localeCompare(b.startTime ?? "") || a.courseName.localeCompare(b.courseName));

  let campusHint: ReturnType<typeof parseCampus> = "UNKNOWN";
  let bestVotes = 0;
  for (const [c, v] of campusVotes) {
    if (v > bestVotes) {
      bestVotes = v;
      campusHint = c as ReturnType<typeof parseCampus>;
    }
  }

  return { exams, campusHint, total: totalOf(obj), dropped };
}

export function parseGradesJson(body: string): {
  grades: Grade[];
  total: number;
  dropped: number;
  needsLaborEducationPatch: string[];
} {
  const obj = requireJsonObject(body, "成绩");
  const rawRows = rowsOf(obj);
  const grades: Grade[] = [];
  const patchTerms = new Set<string>();
  let dropped = 0;

  for (const row of rawRows) {
    const courseName = strField(row, "kcmc").trim();
    if (!courseName) {
      dropped++;
      continue;
    }
    const termNameRaw = strField(row, "xnxqmc").trim();
    const termCode = strField(row, "xnxqdm").trim();
    const parsedTerm = parseTerm(termCode);
    const scoreText = strField(row, "zcj").trim();
    const score = parseGradeScore(scoreText);
    const gpa = parseGradeDouble(strField(row, "cjjd"));
    const credit = parseGradeDouble(strField(row, "xf"));

    if (courseName === LABOR_EDUCATION_COURSE && (!scoreText || gpa === null) && termCode) {
      patchTerms.add(termCode);
    }

    grades.push({
      termName: termNameRaw || parsedTerm?.displayName || "未知学期",
      termShortCode: parsedTerm?.shortCode ?? null,
      termCode: termCode || null,
      courseName,
      courseCategory: strField(row, "kcdlmc").trim(),
      courseSubCategory: strField(row, "kcflmc").trim(),
      studyMode: strField(row, "xdfsmc").trim(),
      scoreText,
      score,
      gpa,
      credit,
    });
  }

  return {
    grades,
    total: totalOf(obj),
    dropped,
    needsLaborEducationPatch: Array.from(patchTerms),
  };
}

export function mergeLaborEducationPatch(
  baseGrades: Grade[],
  patchRows: Grade[],
  termCode: string,
): Grade[] {
  const patch = patchRows.find((g) => g.courseName === LABOR_EDUCATION_COURSE);
  if (!patch || (!patch.scoreText && patch.gpa === null)) return baseGrades;

  return baseGrades.map((g) => {
    const termMatches =
      g.termCode === termCode ||
      (!g.termCode && (!g.termName || g.termName === patch.termName));
    const isTarget =
      g.courseName === LABOR_EDUCATION_COURSE &&
      termMatches &&
      (!g.scoreText || g.gpa === null);
    if (!isTarget) return g;
    return {
      ...g,
      scoreText: patch.scoreText || g.scoreText,
      score: patch.score ?? g.score,
      gpa: patch.gpa ?? g.gpa,
      credit: g.credit ?? patch.credit,
      courseCategory: g.courseCategory || patch.courseCategory,
      courseSubCategory: g.courseSubCategory || patch.courseSubCategory,
      studyMode: g.studyMode || patch.studyMode,
    };
  });
}

export class JxfwClient {
  private readonly rowsPerPage = 200;
  private readonly maxPages = 20;

  constructor(
    public readonly jar: CookieJar,
    private readonly hosts: GdutHosts = PRODUCTION_HOSTS,
  ) {}

  private looksLikeLoginRedirect(location: string): boolean {
    const lower = location.toLowerCase();
    const authHostMatch =
      this.hosts.authserverHost.toLowerCase() !== this.hosts.jxfwHost.toLowerCase() &&
      lower.includes(this.hosts.authserverHost.toLowerCase());
    return (
      authHostMatch ||
      lower.includes("/authserver/login") ||
      lower.includes("/new/ssologin") ||
      lower.endsWith("/login") ||
      lower.includes("/login?") ||
      lower.includes("/login/openid")
    );
  }

  public async probeSession(): Promise<boolean> {
    try {
      const resp = await fetchWithCookies(this.jar, this.hosts.jxfwHome, {
        headers: browserNavigationHeaders(this.hosts.jxfwDefaultReferer, "same-origin"),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location") ?? "";
        await resp.arrayBuffer().catch(() => undefined);
        return !this.looksLikeLoginRedirect(loc);
      }
      if (resp.status !== 200) {
        await resp.arrayBuffer().catch(() => undefined);
        return false;
      }
      const body = await resp.text();
      if (HtmlResponseClassifier.isLoginPage(body) || HtmlResponseClassifier.isServerErrorPage(body)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  public async fetchTerms(): Promise<TermListResult> {
    const body = await this.get(this.hosts.jxfwTermList, this.hosts.jxfwDefaultReferer, "学期列表", true);
    return parseTermListHtml(body);
  }

  public async fetchSchedule(term: Term): Promise<ScheduleFetchResult> {
    let firstError: GdutError | null = null;
    try {
      const res = await this.fetchPersonalDataList(term);
      if (res.courses.length > 0) return res;
      firstError = new GdutError("EMPTY_SCHEDULE", `学期 ${term.shortCode} 课表为空`);
    } catch (err) {
      if (err instanceof GdutError && (err.shouldRetryLogin || err.code === "NETWORK")) throw err;
      firstError = err instanceof GdutError ? err : new GdutError("PARSE", String(err));
    }

    try {
      const url = new URL(this.hosts.jxfwScheduleAllKbList);
      url.searchParams.set("xnxqdm", term.xnxqdm);
      const body = await this.get(url.toString(), this.hosts.jxfwScheduleAllKbReferer, "个人课表(xsAllKbList)", true);
      const rows = parseAllKbListHtml(body);
      const norm = normalizeCourses(rows, term);
      if (norm.courses.length === 0) {
        throw new GdutError("EMPTY_SCHEDULE", `学期 ${term.shortCode} 课表为空`);
      }
      return {
        courses: norm.courses,
        endpoint: "xsAllKbList",
        pagesFetched: 1,
        warnings: norm.warnings,
        truncated: false,
      };
    } catch (err) {
      if (err instanceof GdutError && (err.shouldRetryLogin || err.code === "NETWORK")) throw err;
      if (firstError) {
        const msg2 = err instanceof Error ? err.message : String(err);
        throw new GdutError("PARSE", `获取课表失败: getDataList(${firstError.message}); xsAllKbList(${msg2})`);
      }
      throw err;
    }
  }

  private async fetchPersonalDataList(term: Term): Promise<ScheduleFetchResult> {
    const allRows: RawScheduleRow[] = [];
    let page = 1;
    let pagesFetched = 0;
    let declaredTotal = -1;
    let rawFetched = 0;
    const warnings: string[] = [];

    while (page <= this.maxPages) {
      const body = await this.postForm(
        this.hosts.jxfwScheduleDataList,
        {
          xnxqdm: term.xnxqdm,
          zc: "",
          page: String(page),
          rows: String(this.rowsPerPage),
          sort: "kxh",
          order: "asc",
        },
        this.hosts.jxfwDefaultReferer,
        `个人课表(getDataList 第${page}页)`,
      );
      const parsed = parseDataListPageJson(body);
      pagesFetched++;
      allRows.push(...parsed.rows);
      rawFetched += parsed.rawRowCount;
      if (declaredTotal < 0) declaredTotal = parsed.total;

      if (
        parsed.rawRowCount === 0 ||
        (declaredTotal >= 0 && rawFetched >= declaredTotal) ||
        parsed.rawRowCount < this.rowsPerPage
      ) {
        break;
      }
      page++;
    }

    const hitPageLimit = page > this.maxPages;
    const shortOfTotal = declaredTotal > rawFetched;
    if (hitPageLimit || shortOfTotal) {
      warnings.push(`课表可能未取全 (${rawFetched}/${declaredTotal})`);
    }
    const norm = normalizeCourses(allRows, term);
    warnings.push(...norm.warnings);
    return {
      courses: norm.courses,
      endpoint: "getDataList",
      pagesFetched,
      warnings,
      truncated: hitPageLimit || shortOfTotal,
    };
  }

  public async fetchClassSchedule(term: Term, bjdm: string): Promise<ScheduleFetchResult> {
    if (!bjdm.trim()) throw new GdutError("PARSE", "班级代码 bjdm 不能为空");
    let firstError: GdutError | null = null;

    try {
      const url = new URL(this.hosts.jxfwClassScheduleGetKbRq);
      url.searchParams.set("xnxqdm", term.xnxqdm);
      url.searchParams.set("bjdm", bjdm.trim());
      const body = await this.get(url.toString(), this.hosts.jxfwClassScheduleReferer, "班级课表(getKbRq)", false);
      const parsed = parseClassGetKbRqJson(body);
      if (parsed.rows.length > 0) {
        const norm = normalizeCourses(parsed.rows, term);
        return {
          courses: norm.courses,
          endpoint: "getKbRq",
          pagesFetched: 1,
          warnings: norm.warnings,
          classWeekDates: parsed.weekDates,
          truncated: false,
        };
      }
      firstError = new GdutError("EMPTY_SCHEDULE", `班级 ${bjdm} 在 ${term.shortCode} 课表为空`);
    } catch (err) {
      if (err instanceof GdutError && (err.shouldRetryLogin || err.code === "NETWORK")) throw err;
      firstError = err instanceof GdutError ? err : new GdutError("PARSE", String(err));
    }

    try {
      const url = new URL(this.hosts.jxfwClassScheduleAllKbList);
      url.searchParams.set("xnxqdm", term.xnxqdm);
      url.searchParams.set("bjdm", bjdm.trim());
      const body = await this.get(url.toString(), this.hosts.jxfwClassScheduleReferer, "班级课表(xsAllKbList)", true);
      const rows = parseAllKbListHtml(body);
      const norm = normalizeCourses(rows, term);
      return {
        courses: norm.courses,
        endpoint: "classXsAllKbList",
        pagesFetched: 1,
        warnings: norm.warnings,
        truncated: false,
      };
    } catch (err) {
      if (err instanceof GdutError && (err.shouldRetryLogin || err.code === "NETWORK")) throw err;
      if (firstError) {
        const msg2 = err instanceof Error ? err.message : String(err);
        throw new GdutError("PARSE", `获取班级课表失败: getKbRq(${firstError.message}); xsAllKbList(${msg2})`);
      }
      throw err;
    }
  }

  public async fetchClassCascade(
    term: Term,
    options: { guid: "rxnf" | "zydm" | "xsyxdm"; grade?: string; collegeCode?: string; majorCode?: string },
  ): Promise<ClassOption[]> {
    const body = await this.postForm(
      this.hosts.jxfwClassScheduleFind,
      {
        guid: options.guid,
        xnxqdm: term.xnxqdm,
        xqdm: "",
        rxnf: options.grade ?? "",
        xsyxdm: options.collegeCode ?? "",
        zydm: options.majorCode ?? "",
      },
      this.hosts.jxfwClassScheduleReferer,
      "班级级联(getFind)",
    );
    return parseClassCascadeText(body);
  }

  public async fetchClassCascadeMeta(): Promise<ClassCascadeMeta & { classes: ClassOption[] }> {
    const body = await this.get(
      this.hosts.jxfwClassScheduleMain,
      this.hosts.jxfwDefaultReferer,
      "班级课表主页",
      true,
    );
    return parseClassCascadeMainHtml(body);
  }

  public async fetchExams(term: Term): Promise<ExamFetchResult> {
    const body = await this.postForm(
      this.hosts.jxfwExamDataList,
      {
        xnxqdm: term.xnxqdm,
        page: "1",
        rows: String(this.rowsPerPage),
        sort: "zc,xq,jcdm2",
        order: "asc",
      },
      this.hosts.jxfwDefaultReferer,
      "考试安排",
    );
    return parseExamsJson(body, term);
  }

  public async fetchGrades(term: Term | null = null): Promise<GradeFetchResult> {
    const first = await this.requestGrades(term, 1);
    let grades = [...first.grades];
    const patchTerms = new Set(first.needsLaborEducationPatch);
    let dropped = first.dropped;
    let received = first.grades.length + first.dropped;
    let total = first.total;
    const warnings: string[] = [];

    if (total > received) {
      for (let page = 2; received < total && page <= this.maxPages; page++) {
        const more = await this.requestGrades(term, page);
        if (more.grades.length === 0 && more.dropped === 0) break;
        grades.push(...more.grades);
        for (const t of more.needsLaborEducationPatch) patchTerms.add(t);
        dropped += more.dropped;
        received += more.grades.length + more.dropped;
      }
    }

    const truncated = total > received;
    if (truncated) {
      warnings.push(`成绩只取到 ${received}/${total} 条`);
    }

    // Patch GDUT "劳动教育" empty-score bug when querying all terms (`xnxqdm=""`)
    if (term === null && patchTerms.size > 0) {
      for (const termCode of patchTerms) {
        const patchTerm = parseTerm(termCode);
        if (!patchTerm) continue;
        try {
          const patched = await this.requestGrades(patchTerm, 1);
          grades = mergeLaborEducationPatch(grades, patched.grades, termCode);
        } catch {
          warnings.push(`劳动教育成绩(${termCode})兜底补查失败`);
        }
      }
    }

    return {
      grades,
      summaries: summarizeGrades(grades),
      total,
      dropped,
      warnings,
      truncated,
    };
  }

  private async requestGrades(term: Term | null, page: number) {
    const body = await this.postForm(
      this.hosts.jxfwScoreDataList,
      {
        xnxqdm: term ? term.xnxqdm : "",
        jhlxdm: "",
        sort: "xnxqdm",
        page: String(page),
        rows: String(this.rowsPerPage),
        order: "asc",
      },
      this.hosts.jxfwDefaultReferer,
      `成绩(第${page}页)`,
    );
    return parseGradesJson(body);
  }

  private async get(url: string, referer: string, what: string, allowHtml: boolean): Promise<string> {
    const headers = browserXhrHeaders(referer);
    if (allowHtml) {
      headers.Accept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
    }
    return this.execute(url, { method: "GET", headers }, what, allowHtml);
  }

  private async postForm(
    url: string,
    params: Record<string, string>,
    referer: string,
    what: string,
  ): Promise<string> {
    const fields = new FormFields().addAll(params);
    return this.execute(
      url,
      {
        method: "POST",
        headers: {
          ...browserXhrHeaders(referer),
          Origin: originOf(url),
          "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        },
        body: fields.encode(),
      },
      what,
      false,
    );
  }

  private async execute(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
    what: string,
    allowHtml: boolean,
  ): Promise<string> {
    const resp = await fetchWithCookies(this.jar, url, init);
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location") ?? "";
      await resp.arrayBuffer().catch(() => undefined);
      if (this.looksLikeLoginRedirect(loc)) {
        throw new GdutError("SESSION_EXPIRED", `请求${what}被重定向到登录页`, { detail: loc });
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
    if (resp.status === 403) {
      await resp.arrayBuffer().catch(() => undefined);
      throw new GdutError("ACCESS_DENIED", `请求${what}返回 403`);
    }
    if (resp.status !== 200) {
      await resp.arrayBuffer().catch(() => undefined);
      throw new GdutError("HTTP", `请求${what}失败 (HTTP ${resp.status})`, { statusCode: resp.status });
    }

    const body = await resp.text();
    if (!allowHtml && looksLikeHtml(body)) {
      throw HtmlResponseClassifier.classifyUnexpectedHtml(body, what);
    }
    if (allowHtml) {
      if (HtmlResponseClassifier.isLoginPage(body)) {
        throw new GdutError("SESSION_EXPIRED", `请求${what}返回登录页`, { detail: snippet(body, 200) });
      }
      if (HtmlResponseClassifier.isAccessDeniedPage(body)) {
        throw new GdutError("ACCESS_DENIED", `请求${what}无权访问`);
      }
    }
    return body;
  }
}
