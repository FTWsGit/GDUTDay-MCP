import { describe, expect, it } from "vitest";
import { deriveSemesterStart, TermCalendar } from "../src/domain/calendar.js";
import { getSectionTimeRange, sectionsForTimeRange } from "../src/domain/timetable.js";

describe("TermCalendar and CampusTimetable", () => {
  it("uses floor division for dates before semester start", () => {
    const cal = new TermCalendar("2026-08-31");
    expect(cal.weekOf("2026-08-30")).toBe(0);
    expect(cal.weekOf("2026-08-31")).toBe(1);
    expect(cal.weekOf("2026-09-07")).toBe(2);
    expect(cal.dateOf(3, 2)).toBe("2026-09-15");
  });

  it("derives semester start via mode and ignores outliers", () => {
    const start = deriveSemesterStart([
      { classDate: "2026-08-31", week: 1, dayOfWeek: 1 },
      { classDate: "2026-09-07", week: 2, dayOfWeek: 1 },
      { classDate: "2026-09-14", week: 3, dayOfWeek: 1 },
      { classDate: "2026-09-20", week: 1, dayOfWeek: 1 },
    ]);
    expect(start).toBe("2026-08-31");
  });

  it("maps sections to clock times and back", () => {
    expect(getSectionTimeRange("UNIVERSITY_CITY", 1, 2)).toEqual({
      startTime: "08:30",
      endTime: "10:05",
    });
    expect(getSectionTimeRange("LONGDONG", 1, 2)).toEqual({
      startTime: "08:15",
      endTime: "09:50",
    });
    expect(sectionsForTimeRange("UNIVERSITY_CITY", "14:40", "16:15")).toEqual([6, 7]);
  });
});
