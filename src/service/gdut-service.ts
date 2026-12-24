import { GdutError } from "../errors.js";
import {
  addDaysIso,
  dayOfWeekIso,
  diffDaysIso,
  mondayOfIso,
  nowTimeShanghai,
  resolveTermCalendar,
  todayShanghai,
  type SemesterStartSource,
} from "../domain/calendar.js";
import {
  CAMPUS_DISPLAY_NAMES,
  computeWeightedGpa,
  isGradeFailed,
  isGradePassed,
  parseCampus,
  parseTerm,
  type Campus,
  type ClassOption,
  type ClassWeekDate,
  type Course,
  type Exam,
  type FreeRoomBuilding,
  type RoomOccupancy,
  type RoomRosterEntry,
  type RoomUsageResult,
  type Term,
} from "../domain/models.js";
import { parseAutoSections } from "../domain/sections.js";
import {
  currentOrNextSection,
  getSectionTimeRange,
  sectionsForTimeRange,
} from "../domain/timetable.js";
import { AuthServerClient } from "../protocol/auth.js";
import { CookieJar } from "../protocol/cookies.js";
import { PRODUCTION_HOSTS, type GdutHosts } from "../protocol/endpoints.js";
import { FreeClassroomClient } from "../protocol/freeroom.js";
import { ensureJwcwxSession } from "../protocol/jwcwx.js";
import {
  JxfwClient,
  type ClassCascadeMeta,
  type GradeFetchResult,
  type TermListResult,
} from "../protocol/jxfw.js";
import {
  CacheKeys,
  isDateInRoomUsageCacheWindow,
  LONG_TTL_MS,
  MEDIUM_TTL_MS,
} from "../storage/cache-policy.js";
import { createStoragePaths, type StoragePaths } from "../storage/paths.js";
import {
  CredentialStore,
  JsonCacheStore,
  SessionStore,
  type PersistedCredentials,
  type PersistedSession,
} from "../storage/store.js";

export interface GdutServiceOptions {
  dataDir?: string;
  hosts?: GdutHosts;
  todayProvider?: () => string;
  nowTimeProvider?: () => string;
}

interface CachedSchedule {
  courses: Course[];
  endpoint: string;
  warnings: string[];
  classWeekDates?: ClassWeekDate[];
}

interface CachedExamData {
  exams: Exam[];
  campusHint: Campus;
}

export interface ScheduleSessionItem {
  date: string;
  dayOfWeek: number;
  week: number;
  courseName: string;
  teacher: string;
  classroom: string;
  startSection: number;
  endSection: number;
  startTime: string;
  endTime: string;
  description?: string;
  courseCode?: string;
}

const WEEKDAY_ZH = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

const DIGIT_TO_CN: Record<string, string> = {
  "1": "一",
  "2": "二",
  "3": "三",
  "4": "四",
  "5": "五",
  "6": "六",
  "7": "七",
  "8": "八",
  "9": "九",
};
const CN_TO_DIGIT: Record<string, string> = Object.fromEntries(
  Object.entries(DIGIT_TO_CN).map(([d, c]) => [c, d]),
);

function toDigitPair(token: string): { num: string; cn: string } | null {
  if (DIGIT_TO_CN[token]) return { num: token, cn: DIGIT_TO_CN[token]! };
  if (CN_TO_DIGIT[token]) return { num: CN_TO_DIGIT[token]!, cn: token };
  return null;
}

export function expandBuildingQueryVariants(raw: string): string[] {
  const cleaned = raw.trim().toLowerCase().replaceAll("（", "(").replaceAll("）", ")");
  if (!cleaned) return [];
  const out = new Set<string>([cleaned]);

  const teachMatch = /^教(?:学)?([1-9一二三四五六七八九])(?:号楼)?(\([城东揭]\))?$/.exec(cleaned);
  if (teachMatch) {
    const pair = toDigitPair(teachMatch[1]!);
    const suffix = teachMatch[2] ?? "";
    if (pair) {
      out.add(`教学${pair.cn}号楼${suffix}`);
      out.add(`教学${pair.num}号楼${suffix}`);
    }
  }

  const labMatch = /^实(?:验)?([1-9一二三四五六七八九])(?:号楼)?(\([城东揭]\))?$/.exec(cleaned);
  if (labMatch) {
    const pair = toDigitPair(labMatch[1]!);
    const suffix = labMatch[2] ?? "";
    if (pair) {
      out.add(`实验${pair.cn}号楼${suffix}`);
      out.add(`实验${pair.num}号楼${suffix}`);
    }
  }

  const labLetterMatch = /^实(?:验)?([a-z][0-9]?)(?:楼)?$/.exec(cleaned);
  if (labLetterMatch) {
    out.add(`实验${labLetterMatch[1]}楼`);
  }

  const engMatch = /^工(?:学)?([1-9一二三四五六七八九])(?:号馆)?$/.exec(cleaned);
  if (engMatch) {
    const pair = toDigitPair(engMatch[1]!);
    if (pair) {
      out.add(`工学${pair.cn}号馆`);
      out.add(`工学${pair.num}号馆`);
    }
  }

  const archMatch = /^建(?:筑)?([1-9一二三四五六七八九])(?:号馆)?$/.exec(cleaned);
  if (archMatch) {
    const pair = toDigitPair(archMatch[1]!);
    if (pair) {
      out.add(`建筑${pair.cn}号馆`);
      out.add(`建筑${pair.num}号馆`);
    }
  }

  // Generic numeral swaps inside full names (e.g. "教学2号楼(城)" <-> "教学二号楼(城)").
  const withCn = cleaned.replace(/[1-9]/g, (d) => DIGIT_TO_CN[d] ?? d);
  const withNum = cleaned.replace(/[一二三四五六七八九]/g, (c) => CN_TO_DIGIT[c] ?? c);
  out.add(withCn);
  out.add(withNum);

  return Array.from(out);
}

function matchBuildings(
  buildings: FreeRoomBuilding[],
  rawQuery: string,
  campusFilter?: string,
  preferredCampusName?: string,
): FreeRoomBuilding[] {
  const cFilter = campusFilter?.trim().toLowerCase();
  const pool = cFilter
    ? buildings.filter(
        (b) => b.campusName.toLowerCase().includes(cFilter) || b.campusCode === cFilter,
      )
    : buildings;

  const variants = expandBuildingQueryVariants(rawQuery);
  const normalizeName = (s: string) => s.toLowerCase().replaceAll("（", "(").replaceAll("）", ")");

  const exact = pool.filter((b) => {
    const code = b.code.toLowerCase();
    const name = normalizeName(b.name);
    return variants.some((v) => code === v || name === v);
  });
  let matches =
    exact.length > 0
      ? exact
      : pool.filter((b) => {
          const name = normalizeName(b.name);
          return variants.some((v) => name.includes(v));
        });

  if (matches.length > 1 && !cFilter && preferredCampusName) {
    const inUserCampus = matches.filter((b) => b.campusName === preferredCampusName);
    if (inUserCampus.length === 1) {
      matches = inUserCampus;
    }
  }
  return matches;
}

function naturalRoomCompare(a: string, b: string): number {
  return a.localeCompare(b, "zh-CN", { numeric: true, sensitivity: "base" });
}

function sectionCodesOverlap(sectionCode: string, targetSections: ReadonlySet<number>): boolean {
  if (targetSections.size === 0) return false;
  const parsed = parseAutoSections(sectionCode).sections;
  return parsed.some((s) => targetSections.has(s));
}

function formatSectionRanges(sections: readonly number[]): string {
  if (sections.length === 0) return "";
  const sorted = [...sections].sort((a, b) => a - b);
  const parts: string[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur === prev + 1) {
      prev = cur;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = cur;
    prev = cur;
  }
  parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(",");
}

function parseDateArg(raw: string, today: string): string {
  const s = raw.trim().toLowerCase();
  if (s === "today" || s === "今天") return today;
  if (s === "tomorrow" || s === "明天") return addDaysIso(today, 1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return raw.trim();
  throw new GdutError("PARSE", `日期格式无效: ${raw}（期望 YYYY-MM-DD / today / tomorrow）`);
}

export class GdutService {
  public readonly paths: StoragePaths;
  private readonly hosts: GdutHosts;
  private readonly sessionStore: SessionStore;
  private readonly credentialStore: CredentialStore;
  private readonly cache: JsonCacheStore;
  private readonly authClient: AuthServerClient;
  private readonly todayFn: () => string;
  private readonly nowTimeFn: () => string;

  /** Single-flight mutex so parallel tool calls never trigger concurrent CAS logins. */
  private reloginPromise: Promise<PersistedSession> | null = null;

  constructor(options: GdutServiceOptions = {}) {
    this.paths = createStoragePaths(options.dataDir);
    this.hosts = options.hosts ?? PRODUCTION_HOSTS;
    this.sessionStore = new SessionStore(this.paths);
    this.credentialStore = new CredentialStore(this.paths);
    this.cache = new JsonCacheStore(this.paths);
    this.authClient = new AuthServerClient(this.hosts);
    this.todayFn = options.todayProvider ?? todayShanghai;
    this.nowTimeFn = options.nowTimeProvider ?? nowTimeShanghai;
  }

  // ------------------------------------------------------------------ Auth

  public resolveCredentials(): { creds: PersistedCredentials | null; source: "env" | "file" | "none" } {
    const envId = process.env.GDUT_STUDENT_ID?.trim();
    const envPwd = process.env.GDUT_PASSWORD;
    const envCampusRaw = process.env.GDUT_CAMPUS?.trim();
    const envCampus = envCampusRaw ? parseCampus(envCampusRaw) : undefined;

    if (envId && envPwd) {
      return {
        creds: {
          studentId: envId,
          password: envPwd,
          ...(envCampus && envCampus !== "UNKNOWN" ? { campus: envCampus } : {}),
        },
        source: "env",
      };
    }

    const saved = this.credentialStore.load();
    if (saved && saved.studentId && saved.password) {
      return {
        creds: {
          ...saved,
          ...(envCampus && envCampus !== "UNKNOWN" ? { campus: envCampus } : {}),
        },
        source: "file",
      };
    }
    return { creds: null, source: "none" };
  }

  private resolveCampus(session?: PersistedSession | null): Campus {
    const envCampus = parseCampus(process.env.GDUT_CAMPUS);
    if (envCampus !== "UNKNOWN") return envCampus;
    const creds = this.credentialStore.load();
    if (creds?.campus && creds.campus !== "UNKNOWN") return creds.campus;
    if (session?.campus && session.campus !== "UNKNOWN") return session.campus;
    return "UNIVERSITY_CITY";
  }

  public async login(
    studentId: string,
    password: string,
    options?: { saveCredentials?: boolean; campus?: Campus },
  ): Promise<PersistedSession> {
    const fresh = await this.authClient.login(studentId, password);
    const existing = this.sessionStore.load();
    const campus =
      options?.campus && options.campus !== "UNKNOWN"
        ? options.campus
        : existing?.campus;
    const persisted: PersistedSession = {
      ...fresh,
      ...(campus ? { campus } : {}),
    };
    this.sessionStore.save(persisted);
    if (options?.saveCredentials !== false) {
      this.credentialStore.save({
        studentId: fresh.studentId,
        password,
        ...(campus ? { campus } : {}),
      });
    }
    return persisted;
  }

  public logout(all = false): void {
    this.sessionStore.clear();
    if (all) {
      this.credentialStore.clear();
      this.cache.clearAll();
    }
  }

  private async silentRelogin(): Promise<PersistedSession> {
    if (this.reloginPromise) return this.reloginPromise;
    const run = (async () => {
      const { creds } = this.resolveCredentials();
      if (!creds) {
        throw new GdutError(
          "NOT_CONFIGURED",
          "未找到登录凭据。请运行 `gdutday-mcp login` 或设置 GDUT_STUDENT_ID / GDUT_PASSWORD。",
        );
      }
      const fresh = await this.authClient.login(creds.studentId, creds.password);
      const existing = this.sessionStore.load();
      const persisted: PersistedSession = {
        ...fresh,
        ...(creds.campus && creds.campus !== "UNKNOWN"
          ? { campus: creds.campus }
          : existing?.campus
            ? { campus: existing.campus }
            : {}),
      };
      this.sessionStore.save(persisted);
      return persisted;
    })();

    this.reloginPromise = run;
    try {
      return await run;
    } finally {
      this.reloginPromise = null;
    }
  }

  private async ensureSession(): Promise<PersistedSession> {
    const existing = this.sessionStore.load();
    if (existing && existing.cookies.length > 0) return existing;
    return this.silentRelogin();
  }

  private persistCookies(session: PersistedSession, jar: CookieJar): PersistedSession {
    const updated: PersistedSession = {
      ...session,
      cookies: jar.snapshot(),
      updatedAt: new Date().toISOString(),
    };
    this.sessionStore.save(updated);
    return updated;
  }

  public async withJxfwSession<T>(fn: (client: JxfwClient, session: PersistedSession) => Promise<T>): Promise<T> {
    let session = await this.ensureSession();
    const jar = new CookieJar(session.cookies);
    const client = new JxfwClient(jar, this.hosts);
    try {
      const res = await fn(client, session);
      this.persistCookies(session, jar);
      return res;
    } catch (err) {
      if (err instanceof GdutError && err.shouldRetryLogin) {
        const { creds } = this.resolveCredentials();
        if (!creds) throw err;
        session = await this.silentRelogin();
        const retryJar = new CookieJar(session.cookies);
        const retryClient = new JxfwClient(retryJar, this.hosts);
        const res = await fn(retryClient, session);
        this.persistCookies(session, retryJar);
        return res;
      }
      throw err;
    }
  }

  public async withJwcwxSession<T>(
    fn: (client: FreeClassroomClient, session: PersistedSession) => Promise<T>,
  ): Promise<T> {
    let session = await this.ensureSession();
    let jar = new CookieJar(session.cookies);

    const runWithJar = async (): Promise<T> => {
      if (!jar.hasCookie("JSESSIONID", this.hosts.jwcwxHost)) {
        await ensureJwcwxSession(jar, this.hosts);
        session = this.persistCookies(session, jar);
      }
      const client = new FreeClassroomClient(jar, this.hosts);
      try {
        const res = await fn(client, session);
        this.persistCookies(session, jar);
        return res;
      } catch (err) {
        if (err instanceof GdutError && err.shouldRetryLogin) {
          // Try refreshing jwcwx cookie from existing authserver TGT first.
          await ensureJwcwxSession(jar, this.hosts);
          session = this.persistCookies(session, jar);
          const res = await fn(new FreeClassroomClient(jar, this.hosts), session);
          this.persistCookies(session, jar);
          return res;
        }
        throw err;
      }
    };

    try {
      return await runWithJar();
    } catch (err) {
      if (err instanceof GdutError && err.shouldRetryLogin) {
        const { creds } = this.resolveCredentials();
        if (!creds) throw err;
        session = await this.silentRelogin();
        jar = new CookieJar(session.cookies);
        return runWithJar();
      }
      throw err;
    }
  }

  public async getAuthStatus(probe = false) {
    const session = this.sessionStore.load();
    const { source: credentialSource } = this.resolveCredentials();
    const jar = session ? new CookieJar(session.cookies) : null;
    let sessionValid: boolean | undefined;
    if (probe && session && jar) {
      const client = new JxfwClient(jar, this.hosts);
      sessionValid = await client.probeSession();
      this.persistCookies(session, jar);
    }
    const campus = this.resolveCampus(session);
    return {
      loggedIn: Boolean(session),
      ...(sessionValid !== undefined ? { sessionValid } : {}),
      studentId: session?.studentId ?? null,
      userType: session?.userType ?? null,
      campus: CAMPUS_DISPLAY_NAMES[campus],
      credentialSource,
      cookieDomains: jar ? jar.summarizeDomains() : {},
      updatedAt: session?.updatedAt ?? null,
      cacheEntries: this.cache.countEntries(),
      dataDir: this.paths.dataDir,
    };
  }

  // ------------------------------------------------------------------ Terms

  public async getTerms(forceRefresh = false): Promise<TermListResult> {
    const key = CacheKeys.terms();
    if (!forceRefresh) {
      const hit = this.cache.get<TermListResult>(key);
      if (hit) return hit.data;
    }
    const data = await this.withJxfwSession((c) => c.fetchTerms());
    this.cache.set(key, data, LONG_TTL_MS);
    return data;
  }

  private async resolveTerm(rawTerm?: string, forceRefresh = false): Promise<Term> {
    if (rawTerm && rawTerm.trim()) {
      const parsed = parseTerm(rawTerm);
      if (!parsed) {
        throw new GdutError("PARSE", `无效学期代码: ${rawTerm}（示例: 20261 或 202601）`);
      }
      return parsed;
    }
    const termList = await this.getTerms(forceRefresh);
    const current = termList.current ?? termList.terms[0];
    if (!current) {
      throw new GdutError("PARSE", "无法确定当前学期");
    }
    return current;
  }

  // ------------------------------------------------------------------ Schedules

  private expandSchedule(params: {
    term: Term;
    courses: Course[];
    classWeekDates?: ClassWeekDate[];
    campus: Campus;
    range?: string;
    date?: string;
    startDate?: string;
    endDate?: string;
    week?: number;
  }): {
    term: string;
    campus: string;
    semesterStart: string;
    semesterStartSource: SemesterStartSource;
    currentWeek: number;
    queriedRange: string;
    sessions: ScheduleSessionItem[];
  } {
    const today = this.todayFn();
    const { calendar, source } = resolveTermCalendar(params.term, params.courses, params.classWeekDates);
    const currentWeek = calendar.weekOf(today);

    let dates: string[] = [];
    let queriedRange = "";

    if (params.week !== undefined) {
      const mon = calendar.mondayOf(params.week);
      dates = Array.from({ length: 7 }, (_, i) => addDaysIso(mon, i));
      queriedRange = `week ${params.week} (${dates[0]}..${dates[6]})`;
    } else if (params.date) {
      const d = parseDateArg(params.date, today);
      dates = [d];
      queriedRange = d;
    } else if (params.startDate || params.endDate) {
      const s = parseDateArg(params.startDate ?? today, today);
      const e = parseDateArg(params.endDate ?? s, today);
      const span = Math.min(Math.max(diffDaysIso(s, e), 0), 30);
      dates = Array.from({ length: span + 1 }, (_, i) => addDaysIso(s, i));
      queriedRange = `${dates[0]}..${dates[dates.length - 1]}`;
    } else {
      const mode = (params.range ?? "this_week").toLowerCase();
      if (mode === "today") {
        dates = [today];
        queriedRange = `today (${today})`;
      } else if (mode === "tomorrow") {
        const tm = addDaysIso(today, 1);
        dates = [tm];
        queriedRange = `tomorrow (${tm})`;
      } else if (mode === "next_week") {
        const mon = addDaysIso(mondayOfIso(today), 7);
        dates = Array.from({ length: 7 }, (_, i) => addDaysIso(mon, i));
        queriedRange = `next_week (${dates[0]}..${dates[6]})`;
      } else {
        const mon = mondayOfIso(today);
        dates = Array.from({ length: 7 }, (_, i) => addDaysIso(mon, i));
        queriedRange = `this_week (${dates[0]}..${dates[6]})`;
      }
    }

    const sessions: ScheduleSessionItem[] = [];
    for (const date of dates) {
      const wk = calendar.weekOf(date);
      const dow = dayOfWeekIso(date);
      for (const c of params.courses) {
        if (c.dayOfWeek !== dow) continue;
        if (!c.weeks.includes(wk)) continue;
        const endSection = c.startSection + c.sectionCount - 1;
        const { startTime, endTime } = getSectionTimeRange(params.campus, c.startSection, endSection);
        const desc = c.weeklyDescriptions[wk] || c.description || "";
        sessions.push({
          date,
          dayOfWeek: dow,
          week: wk,
          courseName: c.name,
          teacher: c.teacher,
          classroom: c.classroom,
          startSection: c.startSection,
          endSection,
          startTime,
          endTime,
          ...(desc ? { description: desc } : {}),
          ...(c.courseCode ? { courseCode: c.courseCode } : {}),
        });
      }
    }

    sessions.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.startSection - b.startSection ||
        a.courseName.localeCompare(b.courseName),
    );

    return {
      term: params.term.shortCode,
      campus: CAMPUS_DISPLAY_NAMES[params.campus],
      semesterStart: calendar.weekOneMonday,
      semesterStartSource: source,
      currentWeek,
      queriedRange,
      sessions,
    };
  }

  public async getMySchedule(params: {
    term?: string;
    range?: string;
    date?: string;
    start_date?: string;
    end_date?: string;
    week?: number;
    force_refresh?: boolean;
  }) {
    const term = await this.resolveTerm(params.term, params.force_refresh);
    const cacheKey = CacheKeys.mySchedule(term.shortCode);
    let cached = params.force_refresh ? null : this.cache.get<CachedSchedule>(cacheKey);
    let fromCache = true;

    if (!cached) {
      fromCache = false;
      const fetched = await this.withJxfwSession((c) => c.fetchSchedule(term));
      const payload: CachedSchedule = {
        courses: fetched.courses,
        endpoint: fetched.endpoint,
        warnings: fetched.warnings,
      };
      this.cache.set(cacheKey, payload, MEDIUM_TTL_MS);
      cached = { data: payload, cachedAt: Date.now() };
    }

    const session = this.sessionStore.load();
    const campus = this.resolveCampus(session);
    const expanded = this.expandSchedule({
      term,
      courses: cached.data.courses,
      campus,
      range: params.range,
      date: params.date,
      startDate: params.start_date,
      endDate: params.end_date,
      week: params.week,
    });

    return {
      ...expanded,
      fromCache,
      endpoint: cached.data.endpoint,
      ...(cached.data.warnings.length > 0 ? { warnings: cached.data.warnings } : {}),
    };
  }

  public async searchClasses(params: {
    query?: string;
    college?: string;
    grade?: string;
    term?: string;
    limit?: number;
    force_refresh?: boolean;
  }) {
    const term = await this.resolveTerm(params.term, params.force_refresh);
    const metaKey = CacheKeys.classMeta();
    const classesKey = CacheKeys.classes(term.shortCode);

    let meta = params.force_refresh ? null : this.cache.get<ClassCascadeMeta>(metaKey)?.data ?? null;
    let classes = params.force_refresh ? null : this.cache.get<ClassOption[]>(classesKey)?.data ?? null;

    if (!meta || !classes) {
      await this.withJxfwSession(async (c) => {
        if (!meta) {
          const fullMeta = await c.fetchClassCascadeMeta();
          meta = {
            colleges: fullMeta.colleges,
            grades: fullMeta.grades,
            majors: fullMeta.majors,
          };
          this.cache.set(metaKey, meta, LONG_TTL_MS);
          if (!classes && fullMeta.classes.length > 0 && !params.college && !params.grade) {
            classes = fullMeta.classes;
            this.cache.set(classesKey, classes, LONG_TTL_MS);
          }
        }
        if (!classes) {
          classes = await c.fetchClassCascade(term, { guid: "rxnf" });
          this.cache.set(classesKey, classes, LONG_TTL_MS);
        }
      });
    }

    let list = classes ?? [];
    const collegeQuery = params.college?.trim().toLowerCase();
    if (collegeQuery && meta) {
      const matchedCollege = meta.colleges.find(
        (col) => col.code === collegeQuery || col.name.toLowerCase().includes(collegeQuery),
      );
      if (matchedCollege) {
        const filtered = await this.withJxfwSession((c) =>
          c.fetchClassCascade(term, {
            guid: "rxnf",
            collegeCode: matchedCollege.code,
            grade: params.grade?.trim() ?? "",
          }),
        );
        list = filtered;
      }
    }

    if (params.grade?.trim()) {
      const g = params.grade.trim();
      const shortYear = g.length === 4 ? g.slice(2) : g;
      list = list.filter((c) => c.name.includes(shortYear) || c.name.includes(g));
    }

    if (params.query?.trim()) {
      const tokens = params.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter((c) => {
        const hay = `${c.name} ${c.code}`.toLowerCase();
        return tokens.every((t) => hay.includes(t));
      });
    }

    const limit = Math.max(1, Math.min(params.limit ?? 20, 100));
    return {
      term: term.shortCode,
      totalMatches: list.length,
      classes: list.slice(0, limit),
    };
  }

  public async getClassSchedule(params: {
    class_code: string;
    term?: string;
    range?: string;
    date?: string;
    start_date?: string;
    end_date?: string;
    week?: number;
    force_refresh?: boolean;
  }) {
    const bjdm = params.class_code.trim();
    if (!bjdm) throw new GdutError("PARSE", "class_code (bjdm) 不能为空");
    const term = await this.resolveTerm(params.term, params.force_refresh);
    const cacheKey = CacheKeys.classSchedule(term.shortCode, bjdm);

    let cached = params.force_refresh ? null : this.cache.get<CachedSchedule>(cacheKey);
    let fromCache = true;
    if (!cached) {
      fromCache = false;
      const fetched = await this.withJxfwSession((c) => c.fetchClassSchedule(term, bjdm));
      const payload: CachedSchedule = {
        courses: fetched.courses,
        endpoint: fetched.endpoint,
        warnings: fetched.warnings,
        ...(fetched.classWeekDates ? { classWeekDates: fetched.classWeekDates } : {}),
      };
      this.cache.set(cacheKey, payload, MEDIUM_TTL_MS);
      cached = { data: payload, cachedAt: Date.now() };
    }

    const campus = this.resolveCampus(this.sessionStore.load());
    const expanded = this.expandSchedule({
      term,
      courses: cached.data.courses,
      classWeekDates: cached.data.classWeekDates,
      campus,
      range: params.range,
      date: params.date,
      startDate: params.start_date,
      endDate: params.end_date,
      week: params.week,
    });

    return {
      classCode: bjdm,
      ...expanded,
      fromCache,
      endpoint: cached.data.endpoint,
    };
  }

  // ------------------------------------------------------------------ Exams & Grades

  public async getExams(params: { term?: string; force_refresh?: boolean }) {
    const term = await this.resolveTerm(params.term, params.force_refresh);
    const cacheKey = CacheKeys.exams(term.shortCode);
    let cached = params.force_refresh ? null : this.cache.get<CachedExamData>(cacheKey);
    let fromCache = true;

    if (!cached) {
      fromCache = false;
      const fetched = await this.withJxfwSession((c) => c.fetchExams(term));
      const payload: CachedExamData = {
        exams: fetched.exams,
        campusHint: fetched.campusHint,
      };
      this.cache.set(cacheKey, payload, MEDIUM_TTL_MS);
      cached = { data: payload, cachedAt: Date.now() };

      if (fetched.campusHint !== "UNKNOWN") {
        const sess = this.sessionStore.load();
        if (sess && !sess.campus) {
          this.sessionStore.save({ ...sess, campus: fetched.campusHint });
        }
      }
    }

    const today = this.todayFn();
    return {
      term: term.shortCode,
      campusHint: CAMPUS_DISPLAY_NAMES[cached.data.campusHint] || null,
      fromCache,
      exams: cached.data.exams.map((e) => ({
        courseName: e.courseName,
        courseCode: e.courseCode,
        date: e.date,
        weekday: WEEKDAY_ZH[dayOfWeekIso(e.date)] ?? "",
        daysLeft: diffDaysIso(today, e.date),
        time: e.startTime && e.endTime ? `${e.startTime}-${e.endTime}` : e.startTime ?? "",
        classroom: e.classroom,
        campus: CAMPUS_DISPLAY_NAMES[e.campus] || "",
        category: e.category,
        type: e.arrangementType,
      })),
    };
  }

  public async getGrades(params: { term?: string; force_refresh?: boolean }) {
    const parsedTerm = params.term?.trim() ? parseTerm(params.term) : null;
    if (params.term?.trim() && !parsedTerm) {
      throw new GdutError("PARSE", `无效学期代码: ${params.term}`);
    }
    const cacheKey = CacheKeys.grades(parsedTerm?.shortCode ?? "all");
    let cached = params.force_refresh ? null : this.cache.get<GradeFetchResult>(cacheKey);
    let fromCache = true;

    if (!cached) {
      fromCache = false;
      const fetched = await this.withJxfwSession((c) => c.fetchGrades(parsedTerm));
      this.cache.set(cacheKey, fetched, MEDIUM_TTL_MS);
      cached = { data: fetched, cachedAt: Date.now() };
    }

    const grades = cached.data.grades;
    const totalCredit =
      Math.round(grades.filter(isGradePassed).reduce((s, g) => s + (g.credit ?? 0), 0) * 100) / 100;

    return {
      term: parsedTerm?.shortCode ?? "all",
      fromCache,
      overallGpa: computeWeightedGpa(grades),
      totalPassedCredits: totalCredit,
      failedCount: grades.filter(isGradeFailed).length,
      courseCount: grades.length,
      summaries: cached.data.summaries,
      grades: grades.map((g) => ({
        term: g.termShortCode ?? g.termName,
        courseName: g.courseName,
        score: g.scoreText,
        gpa: g.gpa,
        credit: g.credit,
        studyMode: g.studyMode,
        category: g.courseCategory,
      })),
      ...(cached.data.warnings.length > 0 ? { warnings: cached.data.warnings } : {}),
    };
  }

  // ------------------------------------------------------------------ Free Classrooms

  private async getBuildingsCached(forceRefresh = false): Promise<FreeRoomBuilding[]> {
    const key = CacheKeys.buildings();
    if (!forceRefresh) {
      const hit = this.cache.get<FreeRoomBuilding[]>(key);
      if (hit) return hit.data;
    }
    const list = await this.withJwcwxSession((c) => c.fetchBuildings());
    this.cache.set(key, list, LONG_TTL_MS);
    return list;
  }

  private async getRosterCached(
    buildingCode: string,
    forceRefresh = false,
  ): Promise<RoomRosterEntry[]> {
    const key = CacheKeys.roomRoster(buildingCode);
    if (!forceRefresh) {
      const hit = this.cache.get<RoomRosterEntry[]>(key);
      if (hit) return hit.data;
    }
    const roster = await this.withJwcwxSession((c) => c.fetchRoomRoster(buildingCode));
    if (roster.length > 0) {
      this.cache.set(key, roster, LONG_TTL_MS);
    }
    return roster;
  }

  private async getRoomUsageCached(
    buildingCode: string,
    date: string,
    rosterCodeToName: ReadonlyMap<string, string>,
    forceRefresh = false,
  ): Promise<{ result: RoomUsageResult; fromCache: boolean }> {
    const today = this.todayFn();
    this.cache.pruneRoomUsage(today);

    const key = CacheKeys.roomUsage(buildingCode, date);
    const cacheable = isDateInRoomUsageCacheWindow(date, today);
    if (!forceRefresh && cacheable) {
      const hit = this.cache.get<RoomUsageResult>(key);
      if (hit) return { result: hit.data, fromCache: true };
    }

    const result = await this.withJwcwxSession((c) =>
      c.fetchRoomUsage(buildingCode, date, rosterCodeToName),
    );
    if (cacheable) {
      this.cache.set(key, result, MEDIUM_TTL_MS);
    }
    return { result, fromCache: false };
  }

  public async getFreeClassrooms(params: {
    building: string;
    date?: string;
    campus?: string;
    room?: string;
    sections?: string;
    time_range?: string;
    force_refresh?: boolean;
  }) {
    const today = this.todayFn();
    const date = params.date ? parseDateArg(params.date, today) : today;
    const buildings = await this.getBuildingsCached(params.force_refresh);

    const cFilter = params.campus?.trim().toLowerCase();
    const filteredByCampus = cFilter
      ? buildings.filter(
          (b) => b.campusName.toLowerCase().includes(cFilter) || b.campusCode === cFilter,
        )
      : buildings;
    const preferredCampus = CAMPUS_DISPLAY_NAMES[this.resolveCampus(this.sessionStore.load())];
    const partial = matchBuildings(buildings, params.building, params.campus, preferredCampus);

    if (partial.length === 0) {
      return {
        matched: false as const,
        message: `未找到匹配「${params.building}」的教学楼`,
        candidates: filteredByCampus.slice(0, 15).map((b) => ({
          code: b.code,
          name: b.name,
          campus: b.campusName,
        })),
      };
    }

    if (partial.length > 1) {
      return {
        matched: false as const,
        message: `「${params.building}」匹配到多栋教学楼，请指定更准确的名称或校区`,
        candidates: partial.map((b) => ({
          code: b.code,
          name: b.name,
          campus: b.campusName,
        })),
      };
    }

    const building = partial[0]!;
    const buildingCampus = parseCampus(building.campusName);
    const roster = await this.getRosterCached(building.code, params.force_refresh);
    const rosterCodeToName = new Map<string, string>();
    for (const r of roster) {
      if (r.code && r.name) rosterCodeToName.set(r.code, r.name);
    }

    const { result: usage, fromCache } = await this.getRoomUsageCached(
      building.code,
      date,
      rosterCodeToName,
      params.force_refresh,
    );

    // Union of roster + occupied rows ensures all-day free rooms never disappear.
    const allRoomNamesSet = new Set<string>();
    for (const r of roster) allRoomNamesSet.add(r.name);
    for (const occ of usage.rows) {
      if (occ.room) allRoomNamesSet.add(occ.room);
    }

    const roomFilter = params.room?.trim().toLowerCase();
    const roomNames = Array.from(allRoomNamesSet)
      .filter((name) => (!roomFilter ? true : name.toLowerCase().includes(roomFilter)))
      .sort(naturalRoomCompare);

    const byRoom = new Map<string, RoomOccupancy[]>();
    for (const occ of usage.rows) {
      const list = byRoom.get(occ.room);
      if (list) list.push(occ);
      else byRoom.set(occ.room, [occ]);
    }

    // Resolve target sections from `sections` or `time_range` ("now" or "HH:mm-HH:mm").
    let targetSections: number[] = [];
    let queriedSlot: string | null = null;
    if (params.sections?.trim()) {
      targetSections = parseAutoSections(params.sections).sections;
      queriedSlot = formatSectionRanges(targetSections);
    } else if (params.time_range?.trim()) {
      const tr = params.time_range.trim().toLowerCase();
      if (tr === "now" || tr === "现在") {
        const cur = currentOrNextSection(buildingCampus, this.nowTimeFn());
        if (cur !== null) {
          targetSections = [cur];
          const range = getSectionTimeRange(buildingCampus, cur, cur);
          queriedSlot = `第${cur}节 (${range.startTime}-${range.endTime})`;
        } else {
          queriedSlot = "今日课程已全部结束";
        }
      } else {
        const m = /^(\d{1,2}:\d{2})\s*[-~～]\s*(\d{1,2}:\d{2})$/.exec(tr);
        if (m) {
          targetSections = sectionsForTimeRange(buildingCampus, m[1]!, m[2]!);
          queriedSlot = `${m[1]}-${m[2]}`;
        }
      }
    }

    const targetSet = new Set(targetSections);
    const hasSlotFilter = targetSet.size > 0;

    const freeRooms: Array<{ room: string; allDayFree: boolean }> = [];
    const occupiedRooms: Array<{
      room: string;
      events: Array<{
        sections: string;
        time: string;
        type: string;
        courseName?: string;
        teacher?: string;
      }>;
    }> = [];

    for (const roomName of roomNames) {
      const occs = byRoom.get(roomName) ?? [];
      const allDayFree = occs.length === 0;
      const busyInSlot = hasSlotFilter
        ? occs.some((o) => sectionCodesOverlap(o.sectionCode, targetSet))
        : !allDayFree;

      if (!busyInSlot) {
        freeRooms.push({ room: roomName, allDayFree });
      }
      if (occs.length > 0 && (roomFilter || !hasSlotFilter || busyInSlot)) {
        const events = occs
          .map((o) => {
            const secs = parseAutoSections(o.sectionCode).sections;
            const timeRange =
              secs.length > 0
                ? getSectionTimeRange(buildingCampus, secs[0]!, secs[secs.length - 1]!)
                : null;
            return {
              sections: formatSectionRanges(secs) || o.sectionCode,
              time: timeRange ? `${timeRange.startTime}-${timeRange.endTime}` : "",
              type: o.usageType === "CLASS" ? "上课" : o.usageType === "BORROWED" ? "借用" : "占用",
              ...(o.courseName ? { courseName: o.courseName } : {}),
              ...(o.teacher ? { teacher: o.teacher } : {}),
            };
          })
          .sort((a, b) => a.time.localeCompare(b.time));
        occupiedRooms.push({ room: roomName, events });
      }
    }

    return {
      matched: true as const,
      building: { code: building.code, name: building.name, campus: building.campusName },
      date,
      weekday: WEEKDAY_ZH[dayOfWeekIso(date)] ?? "",
      rosterCount: roster.length,
      queriedSlot,
      fromCache,
      freeCount: freeRooms.length,
      freeRooms,
      occupiedRooms,
      ...(usage.unassigned.length > 0
        ? {
            unassignedBorrowings: usage.unassigned.map((u) => ({
              sections: formatSectionRanges(parseAutoSections(u.sectionCode).sections) || u.sectionCode,
              teacher: u.teacher,
              type: u.usageType,
            })),
          }
        : {}),
    };
  }
}
