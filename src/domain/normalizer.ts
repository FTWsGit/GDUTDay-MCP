import type { Course, Term } from "./models.js";
import { parseCommaSections, parsePairedSections, splitIntoRuns } from "./sections.js";

export interface RawScheduleRow {
  courseName: string;
  courseCode: string;
  teachingClass: string;
  classroom: string;
  teacher: string;
  dayOfWeek: number;
  sectionsRaw: string;
  sectionsPaired: boolean;
  weeks: number[];
  description: string;
  classDate: string | null;
  studentCount?: number;
}

export interface NormalizeOutcome {
  courses: Course[];
  droppedRows: number;
  warnings: string[];
}

const SPECIAL_ROOM_SUFFIX = /[(（]\s*专用课室\s*[)）]|专用课室/g;
const CJK_ADJACENT_SPACE = /(?<=[\u4e00-\u9fff])[\s\u3000]+|[\s\u3000]+(?=[\u4e00-\u9fff])/g;

export function normalizeClassroom(raw: string | null | undefined): string {
  const s = raw?.trim() ?? "";
  if (!s) return "";
  return s.replace(SPECIAL_ROOM_SUFFIX, "").replace(CJK_ADJACENT_SPACE, "").trim();
}

export function normalizeMultiValue(raw: string | null | undefined, separator = "、"): string {
  const s = raw?.trim() ?? "";
  if (!s) return "";
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of s.split(/[,，;；、]/)) {
    const t = part.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out.join(separator);
}

export function parseDateLenient(raw: string | null | undefined): string | null {
  const s = raw?.trim() ?? "";
  if (!s) return null;
  const datePart = s.split(/[ T]/)[0] ?? "";
  if (!datePart) return null;

  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(datePart))) {
    return formatValidDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  if ((m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(datePart))) {
    return formatValidDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(datePart))) {
    return formatValidDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  if ((m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(datePart))) {
    return formatValidDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  return null;
}

function formatValidDate(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

interface GroupAcc {
  termShortCode: string;
  name: string;
  courseCode: string;
  teachingClass: string;
  classroom: string;
  teacher: string;
  dayOfWeek: number;
  startSection: number;
  sectionCount: number;
  weeks: Set<number>;
  dates: string[];
  description: string;
  weeklyDescriptions: Record<number, string>;
  studentCount?: number;
}

export function normalizeCourses(rows: readonly RawScheduleRow[], term: Term): NormalizeOutcome {
  if (rows.length === 0) return { courses: [], droppedRows: 0, warnings: [] };

  const groups = new Map<string, GroupAcc>();
  let droppedRows = 0;

  for (const row of rows) {
    if (!row.courseName.trim() || row.dayOfWeek < 1 || row.dayOfWeek > 7 || row.weeks.length === 0) {
      droppedRows++;
      continue;
    }
    const parsed = row.sectionsPaired
      ? parsePairedSections(row.sectionsRaw)
      : parseCommaSections(row.sectionsRaw);
    const runs = splitIntoRuns(parsed.sections);
    if (runs.length === 0) {
      droppedRows++;
      continue;
    }

    for (const run of runs) {
      const key = [
        row.courseCode,
        row.teachingClass,
        row.courseName,
        row.dayOfWeek,
        run.start,
        run.count,
        row.classroom,
        row.teacher,
      ].join("|");
      let acc = groups.get(key);
      if (!acc) {
        acc = {
          termShortCode: term.shortCode,
          name: row.courseName.trim(),
          courseCode: row.courseCode.trim(),
          teachingClass: row.teachingClass.trim(),
          classroom: row.classroom.trim(),
          teacher: row.teacher.trim(),
          dayOfWeek: row.dayOfWeek,
          startSection: run.start,
          sectionCount: run.count,
          weeks: new Set<number>(),
          dates: [],
          description: "",
          weeklyDescriptions: {},
        };
        groups.set(key, acc);
      }
      for (const w of row.weeks) acc.weeks.add(w);
      if (row.classDate) acc.dates.push(row.classDate);
      if (row.studentCount && row.studentCount > 0) {
        acc.studentCount = Math.max(acc.studentCount ?? 0, row.studentCount);
      }
      const desc = row.description.trim();
      if (desc) {
        if (!acc.description) acc.description = desc;
        for (const w of row.weeks) acc.weeklyDescriptions[w] = desc;
      }
    }
  }

  const warnings: string[] = [];
  const courses: Course[] = [];
  for (const acc of groups.values()) {
    const sortedWeeks = Array.from(acc.weeks).sort((a, b) => a - b);
    const sortedDates = [...acc.dates].sort();
    const usableDates = sortedDates.length === sortedWeeks.length ? sortedDates : [];
    if (sortedDates.length > 0 && usableDates.length === 0) {
      warnings.push(`课程「${acc.name}」日期数与周次数不一致，已忽略日期`);
    }
    courses.push({
      termShortCode: acc.termShortCode,
      name: acc.name,
      teacher: acc.teacher,
      classroom: acc.classroom,
      dayOfWeek: acc.dayOfWeek,
      startSection: acc.startSection,
      sectionCount: acc.sectionCount,
      weeks: sortedWeeks,
      description: acc.description,
      weeklyDescriptions: acc.weeklyDescriptions,
      teachingClass: acc.teachingClass,
      courseCode: acc.courseCode,
      classDates: usableDates,
      ...(acc.studentCount !== undefined ? { studentCount: acc.studentCount } : {}),
    });
  }

  courses.sort(
    (a, b) =>
      a.dayOfWeek - b.dayOfWeek ||
      a.startSection - b.startSection ||
      a.name.localeCompare(b.name) ||
      a.teachingClass.localeCompare(b.teachingClass),
  );

  return { courses, droppedRows, warnings };
}
