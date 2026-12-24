import type { ClassWeekDate, Course, Term } from "./models.js";

export const DEFAULT_TOTAL_WEEKS = 20;

export const KNOWN_SEMESTER_STARTS: Readonly<Record<string, string>> = {
  "20251": "2025-09-01",
  "20252": "2026-03-09",
  "20261": "2026-08-31",
};

export interface SemesterStartSample {
  classDate: string;
  week: number;
  dayOfWeek: number;
}

function parseIsoDateUtc(iso: string): Date {
  const [y, m, d] = iso.split("-").map((x) => Number.parseInt(x, 10));
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

export function formatIsoDateUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDaysIso(iso: string, days: number): string {
  const dt = parseIsoDateUtc(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatIsoDateUtc(dt);
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const a = parseIsoDateUtc(fromIso).getTime();
  const b = parseIsoDateUtc(toIso).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** 1 = Monday ... 7 = Sunday. */
export function dayOfWeekIso(iso: string): number {
  const dow = parseIsoDateUtc(iso).getUTCDay();
  return dow === 0 ? 7 : dow;
}

export function mondayOfIso(iso: string): string {
  const dow = dayOfWeekIso(iso);
  return addDaysIso(iso, -(dow - 1));
}

/** Current local date in Asia/Shanghai (YYYY-MM-DD). */
export function todayShanghai(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "2026";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

/** Current local HH:mm in Asia/Shanghai. */
export function nowTimeShanghai(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = parts.find((p) => p.type === "hour")?.value ?? "00";
  const m = parts.find((p) => p.type === "minute")?.value ?? "00";
  return `${h === "24" ? "00" : h}:${m}`;
}

export function deriveSemesterStart(samples: readonly SemesterStartSample[]): string | null {
  const counts = new Map<string, number>();
  for (const s of samples) {
    if (s.week < 1 || s.dayOfWeek < 1 || s.dayOfWeek > 7) continue;
    const rawMonday = addDaysIso(s.classDate, -(s.week - 1) * 7 - (s.dayOfWeek - 1));
    const aligned = mondayOfIso(rawMonday);
    counts.set(aligned, (counts.get(aligned) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return sorted[0]?.[0] ?? null;
}

export function samplesFromCourses(courses: readonly Course[]): SemesterStartSample[] {
  const out: SemesterStartSample[] = [];
  for (const c of courses) {
    if (c.classDates.length === 0 || c.classDates.length !== c.weeks.length) continue;
    const weeks = [...c.weeks].sort((a, b) => a - b);
    const dates = [...c.classDates].sort();
    for (let i = 0; i < weeks.length; i++) {
      out.push({
        classDate: dates[i]!,
        week: weeks[i]!,
        dayOfWeek: c.dayOfWeek,
      });
    }
  }
  return out;
}

export function guessSemesterStart(year: number, semester: number): string {
  if (semester === 1) {
    const sept1 = `${year}-09-01`;
    const dow = dayOfWeekIso(sept1);
    return dow === 1 ? sept1 : addDaysIso(sept1, 8 - dow);
  }
  const feb24 = `${year + 1}-02-24`;
  return mondayOfIso(feb24);
}

export type SemesterStartSource = "derived" | "known_table" | "guessed";

export function resolveTermCalendar(
  term: Term,
  courses: readonly Course[],
  classWeekDates?: readonly ClassWeekDate[],
): { calendar: TermCalendar; source: SemesterStartSource } {
  const samples = samplesFromCourses(courses);
  if (classWeekDates && classWeekDates.length > 0) {
    for (const wd of classWeekDates) {
      samples.push({ classDate: wd.date, week: wd.week, dayOfWeek: 1 });
    }
  }
  const derived = deriveSemesterStart(samples);
  if (derived) return { calendar: new TermCalendar(derived), source: "derived" };

  const known = KNOWN_SEMESTER_STARTS[term.shortCode];
  if (known) return { calendar: new TermCalendar(known), source: "known_table" };

  return { calendar: new TermCalendar(guessSemesterStart(term.year, term.semester)), source: "guessed" };
}

export class TermCalendar {
  public readonly weekOneMonday: string;

  constructor(
    semesterStart: string,
    public readonly totalWeeks: number = DEFAULT_TOTAL_WEEKS,
  ) {
    this.weekOneMonday = mondayOfIso(semesterStart);
  }

  /**
   * Week index (1-based). Returns <= 0 before semester starts (uses Math.floor, never trunc-toward-zero).
   */
  public weekOf(dateIso: string): number {
    const days = diffDaysIso(this.weekOneMonday, dateIso);
    return Math.floor(days / 7) + 1;
  }

  public dateOf(week: number, dayOfWeek: number): string {
    return addDaysIso(this.weekOneMonday, (week - 1) * 7 + (dayOfWeek - 1));
  }

  public mondayOf(week: number): string {
    return addDaysIso(this.weekOneMonday, (week - 1) * 7);
  }

  public sundayOf(week: number): string {
    return addDaysIso(this.mondayOf(week), 6);
  }
}
