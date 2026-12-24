import type { Campus } from "./models.js";

export interface Period {
  index: number;
  start: string;
  end: string;
}

const UNIVERSITY_CITY: ReadonlyArray<[string, string]> = [
  ["08:30", "09:15"],
  ["09:20", "10:05"],
  ["10:25", "11:10"],
  ["11:15", "12:00"],
  ["13:50", "14:35"],
  ["14:40", "15:25"],
  ["15:30", "16:15"],
  ["16:30", "17:15"],
  ["17:20", "18:05"],
  ["18:30", "19:15"],
  ["19:20", "20:05"],
  ["20:10", "20:55"],
  ["21:00", "21:45"],
  ["21:50", "22:35"],
];

const DONGFENG_LONGDONG: ReadonlyArray<[string, string]> = [
  ["08:15", "09:00"],
  ["09:05", "09:50"],
  ["10:10", "10:55"],
  ["11:00", "11:45"],
  ["13:30", "14:15"],
  ["14:20", "15:05"],
  ["15:10", "15:55"],
  ["16:15", "17:00"],
  ["17:05", "17:50"],
  ["18:30", "19:15"],
  ["19:20", "20:05"],
  ["20:10", "20:55"],
  ["21:00", "21:45"],
  ["21:50", "22:35"],
];

const PANYU: ReadonlyArray<[string, string]> = [
  ["08:30", "09:15"],
  ["09:20", "10:05"],
  ["10:20", "11:05"],
  ["11:10", "11:55"],
  ["13:40", "14:25"],
  ["14:30", "15:15"],
  ["15:20", "16:05"],
  ["16:15", "17:00"],
  ["17:05", "17:50"],
  ["19:30", "21:30"],
  ["19:30", "21:30"],
  ["19:30", "21:30"],
  ["21:35", "22:20"],
  ["22:25", "23:10"],
];

function toPeriods(ranges: ReadonlyArray<[string, string]>): Period[] {
  return ranges.map(([start, end], i) => ({ index: i + 1, start, end }));
}

export function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.trim().split(":");
  const hh = Number.parseInt(h ?? "", 10);
  const mm = Number.parseInt(m ?? "", 10);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return Number.NaN;
  return hh * 60 + mm;
}

export function getCampusTimetable(campus: Campus): Period[] {
  switch (campus) {
    case "DONGFENG_ROAD":
    case "LONGDONG":
      return toPeriods(DONGFENG_LONGDONG);
    case "PANYU":
      return toPeriods(PANYU);
    case "UNIVERSITY_CITY":
    case "UNKNOWN":
    default:
      return toPeriods(UNIVERSITY_CITY);
  }
}

export function getSectionTimeRange(
  campus: Campus,
  startSection: number,
  endSection: number,
): { startTime: string; endTime: string } {
  const periods = getCampusTimetable(campus);
  const s = Math.max(1, Math.min(periods.length, startSection));
  const e = Math.max(s, Math.min(periods.length, endSection));
  return {
    startTime: periods[s - 1]!.start,
    endTime: periods[e - 1]!.end,
  };
}

/**
 * Finds all sections overlapping [startHHmm, endHHmm].
 * If no exact overlap (e.g., break time), returns empty array.
 */
export function sectionsForTimeRange(
  campus: Campus,
  startHHmm: string,
  endHHmm: string,
): number[] {
  const startMin = timeToMinutes(startHHmm);
  const endMin = timeToMinutes(endHHmm);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) return [];
  const periods = getCampusTimetable(campus);
  const hits: number[] = [];
  for (const p of periods) {
    const pStart = timeToMinutes(p.start);
    const pEnd = timeToMinutes(p.end);
    if (pStart < endMin && pEnd > startMin) {
      hits.push(p.index);
    }
  }
  return hits;
}

/**
 * Returns the section currently in progress at `nowHHmm`, or the next upcoming section
 * if `nowHHmm` is during a break (before the last period ends). Returns null after classes end.
 */
export function currentOrNextSection(campus: Campus, nowHHmm: string): number | null {
  const nowMin = timeToMinutes(nowHHmm);
  if (!Number.isFinite(nowMin)) return null;
  const periods = getCampusTimetable(campus);
  for (const p of periods) {
    const pStart = timeToMinutes(p.start);
    const pEnd = timeToMinutes(p.end);
    if (nowMin >= pStart && nowMin < pEnd) return p.index;
    if (nowMin < pStart) return p.index;
  }
  return null;
}
