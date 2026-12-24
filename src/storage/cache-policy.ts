import { addDaysIso, mondayOfIso, todayShanghai } from "../domain/calendar.js";

/** 30 days for mostly-static catalogs: terms, buildings, room rosters, class directory. */
export const LONG_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 24 hours for dynamic data: schedules, exams, grades, and on-demand room occupancy. */
export const MEDIUM_TTL_MS = 24 * 60 * 60 * 1000;

export function getRoomUsageCacheWindow(today: string = todayShanghai()): {
  startDate: string;
  endDate: string;
} {
  const startDate = mondayOfIso(today);
  const endDate = addDaysIso(startDate, 13); // Monday of current week through Sunday of next week
  return { startDate, endDate };
}

export function isDateInRoomUsageCacheWindow(
  date: string,
  today: string = todayShanghai(),
): boolean {
  const { startDate, endDate } = getRoomUsageCacheWindow(today);
  return date >= startDate && date <= endDate;
}

export const CacheKeys = {
  terms: () => "terms",
  buildings: () => "buildings",
  roomRoster: (buildingCode: string) => `roster-${buildingCode}`,
  roomUsage: (buildingCode: string, date: string) => `room-usage-${buildingCode}-${date}`,
  classMeta: () => "class-meta",
  classes: (xnxqdm: string) => `classes-${xnxqdm}`,
  mySchedule: (xnxqdm: string) => `my-schedule-${xnxqdm}`,
  classSchedule: (xnxqdm: string, bjdm: string) => `class-schedule-${xnxqdm}-${bjdm}`,
  exams: (xnxqdm: string) => `exams-${xnxqdm}`,
  grades: (xnxqdm?: string | null) => `grades-${xnxqdm || "all"}`,
};
