export type Campus =
  | "UNIVERSITY_CITY"
  | "DONGFENG_ROAD"
  | "LONGDONG"
  | "PANYU"
  | "UNKNOWN";

export const CAMPUS_DISPLAY_NAMES: Record<Campus, string> = {
  UNIVERSITY_CITY: "大学城校区",
  DONGFENG_ROAD: "东风路校区",
  LONGDONG: "龙洞校区",
  PANYU: "番禺校区",
  UNKNOWN: "",
};

export function parseCampus(raw: string | null | undefined): Campus {
  if (!raw || !raw.trim()) return "UNKNOWN";
  const s = raw.trim();
  if (s === "大学城校区" || s.includes("大学城")) return "UNIVERSITY_CITY";
  if (s === "东风路校区" || s.includes("东风路")) return "DONGFENG_ROAD";
  if (s === "龙洞校区" || s.includes("龙洞")) return "LONGDONG";
  if (s === "番禺校区" || s.includes("番禺")) return "PANYU";
  return "UNKNOWN";
}

export interface Term {
  year: number;
  semester: number;
  shortCode: string;
  xnxqdm: string;
  displayName: string;
}

export function createTerm(year: number, semester: number): Term {
  const shortCode = `${year}${semester}`;
  const xnxqdm = `${year}${String(semester).padStart(2, "0")}`;
  const semText = semester === 1 ? "第一学期" : semester === 2 ? "第二学期" : `第${semester}学期`;
  return {
    year,
    semester,
    shortCode,
    xnxqdm,
    displayName: `${year}-${year + 1}学年${semText}`,
  };
}

export function parseTerm(raw: string | null | undefined): Term | null {
  const s = raw?.trim() ?? "";
  if (!/^\d{5,6}$/.test(s)) return null;
  const year = Number.parseInt(s.slice(0, 4), 10);
  const semester = Number.parseInt(s.slice(4), 10);
  if (!Number.isFinite(year) || !Number.isFinite(semester) || semester < 1 || semester > 9) {
    return null;
  }
  return createTerm(year, semester);
}

export function compareTerms(a: Term, b: Term): number {
  return a.year !== b.year ? a.year - b.year : a.semester - b.semester;
}

export function sortTermsDesc(terms: Term[]): Term[] {
  return [...terms].sort((a, b) => compareTerms(b, a));
}

export const MAX_WEEK = 25;

export function parseWeeks(raw: string | null | undefined): number[] {
  const s = raw?.trim() ?? "";
  if (!s) return [];
  const out = new Set<number>();
  for (const part of s.split(/[,，;；、\s]+/)) {
    const token = part.trim();
    if (!token) continue;
    const rangeMatch = /^(\d+)\s*[-~～]\s*(\d+)$/.exec(token);
    if (rangeMatch) {
      const from = Number.parseInt(rangeMatch[1]!, 10);
      const to = Number.parseInt(rangeMatch[2]!, 10);
      if (to >= from) {
        for (let w = from; w <= to; w++) {
          if (w >= 1 && w <= MAX_WEEK) out.add(w);
        }
      }
      continue;
    }
    const w = Number.parseInt(token, 10);
    if (Number.isFinite(w) && w >= 1 && w <= MAX_WEEK) out.add(w);
  }
  return Array.from(out).sort((a, b) => a - b);
}

export interface Course {
  termShortCode: string;
  name: string;
  teacher: string;
  classroom: string;
  dayOfWeek: number;
  startSection: number;
  sectionCount: number;
  weeks: number[];
  description: string;
  weeklyDescriptions: Record<number, string>;
  teachingClass: string;
  courseCode: string;
  /** Sorted ISO dates aligned with `weeks` when returned by `getDataList` / `getKbRq`. */
  classDates: string[];
  studentCount?: number;
}

export interface ClassWeekDate {
  week: number;
  date: string;
}

export interface ClassOption {
  code: string;
  name: string;
}

export interface Exam {
  termShortCode: string;
  courseName: string;
  courseCode: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  classroom: string;
  campus: Campus;
  category: string;
  arrangementType: string;
}

export function parseExamTimeRange(raw: string | null | undefined): {
  startTime: string | null;
  endTime: string | null;
} {
  const s = raw?.trim() ?? "";
  if (!s) return { startTime: null, endTime: null };
  const parts = s.split(/--|~|～|—|-/).map((p) => p.trim()).filter(Boolean);
  const timeRe = /^\d{1,2}:\d{2}$/;
  const norm = (t: string | undefined): string | null => {
    if (!t || !timeRe.test(t)) return null;
    const [h, m] = t.split(":");
    return `${String(Number.parseInt(h!, 10)).padStart(2, "0")}:${m}`;
  };
  return {
    startTime: norm(parts[0]),
    endTime: norm(parts[1]),
  };
}

export interface Grade {
  termName: string;
  termShortCode: string | null;
  termCode: string | null;
  courseName: string;
  courseCategory: string;
  courseSubCategory: string;
  studyMode: string;
  scoreText: string;
  score: number | null;
  gpa: number | null;
  credit: number | null;
}

const GRADE_WORDS = new Set([
  "优秀",
  "良好",
  "中等",
  "及格",
  "合格",
  "通过",
  "不合格",
  "不通过",
  "缺考",
  "缓考",
]);
const PASS_WORDS = new Set(["优秀", "良好", "中等", "及格", "合格", "通过"]);
const FAIL_WORDS = new Set(["不合格", "不通过", "缺考"]);

export function parseGradeScore(raw: string | null | undefined): number | null {
  const s = raw?.trim() ?? "";
  if (!s || GRADE_WORDS.has(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export function parseGradeDouble(raw: string | null | undefined): number | null {
  const s = raw?.trim() ?? "";
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function gradeCountsTowardsGpa(g: Grade): boolean {
  return g.score !== null && g.gpa !== null && (g.credit ?? 0) > 0;
}

export function isGradePassed(g: Grade): boolean {
  return g.score !== null ? g.score >= 60 : PASS_WORDS.has(g.scoreText);
}

export function isGradeFailed(g: Grade): boolean {
  return g.score !== null ? g.score < 60 : FAIL_WORDS.has(g.scoreText);
}

export interface TermGradeSummary {
  termName: string;
  termShortCode: string | null;
  weightedGpa: number | null;
  totalCredit: number;
  failedCount: number;
  courseCount: number;
}

export function computeWeightedGpa(grades: Grade[]): number | null {
  let creditSum = 0;
  let weightedSum = 0;
  for (const g of grades) {
    if (!gradeCountsTowardsGpa(g)) continue;
    const credit = g.credit ?? 0;
    const gpa = g.gpa ?? 0;
    creditSum += credit;
    weightedSum += gpa * credit;
  }
  if (creditSum <= 0) return null;
  return Math.round((weightedSum / creditSum) * 1000) / 1000;
}

export function summarizeGrades(grades: Grade[]): TermGradeSummary[] {
  const grouped = new Map<string, Grade[]>();
  for (const g of grades) {
    const arr = grouped.get(g.termName);
    if (arr) arr.push(g);
    else grouped.set(g.termName, [g]);
  }
  const summaries: TermGradeSummary[] = [];
  for (const [termName, rows] of grouped) {
    let bestTerm: Term | null = null;
    for (const r of rows) {
      const t = parseTerm(r.termShortCode);
      if (t && (!bestTerm || compareTerms(t, bestTerm) > 0)) bestTerm = t;
    }
    const totalCredit =
      Math.round(rows.filter(isGradePassed).reduce((s, r) => s + (r.credit ?? 0), 0) * 100) / 100;
    summaries.push({
      termName,
      termShortCode: bestTerm?.shortCode ?? null,
      weightedGpa: computeWeightedGpa(rows),
      totalCredit,
      failedCount: rows.filter(isGradeFailed).length,
      courseCount: rows.length,
    });
  }
  summaries.sort((a, b) => {
    const ta = parseTerm(a.termShortCode);
    const tb = parseTerm(b.termShortCode);
    if (ta && tb) return compareTerms(tb, ta);
    if (ta) return -1;
    if (tb) return 1;
    return a.termName.localeCompare(b.termName);
  });
  return summaries;
}

export interface FreeRoomBuilding {
  code: string;
  name: string;
  campusCode: string;
  campusName: string;
}

export type RoomUsageType = "CLASS" | "BORROWED" | "UNKNOWN";

export interface RoomOccupancy {
  room: string;
  roomCode: string;
  courseName: string;
  teacher: string;
  teachingClass: string;
  sectionCode: string;
  dayOfWeek: number | null;
  week: number | null;
  termCode: string;
  attendees: number | null;
  capacity: number | null;
  usageType: RoomUsageType;
  summary: string;
  teachingLink: string;
}

export interface RoomRosterEntry {
  code: string;
  name: string;
}

export interface RoomUsageResult {
  rows: RoomOccupancy[];
  unassigned: RoomOccupancy[];
}
