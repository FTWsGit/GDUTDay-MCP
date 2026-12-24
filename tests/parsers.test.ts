import { describe, expect, it } from "vitest";
import { createTerm } from "../src/domain/models.js";
import { normalizeCourses } from "../src/domain/normalizer.js";
import {
  parseRoomRosterHtml,
  parseRoomUsageJson,
} from "../src/protocol/freeroom.js";
import {
  mergeLaborEducationPatch,
  parseAllKbListHtml,
  parseClassCascadeMainHtml,
  parseClassCascadeText,
  parseClassGetKbRqJson,
  parseDataListPageJson,
  parseExamsJson,
  parseGradesJson,
  parseTermListHtml,
} from "../src/protocol/jxfw.js";

describe("jxfw and jwcwx parsers", () => {
  const term = createTerm(2026, 1);

  it("parses term list html", () => {
    const html = `
      <select name="xnxqdm">
        <option value='202502'>2025-2026学年第二学期</option>
        <option value='202601' selected>2026-2027学年第一学期</option>
      </select>`;
    const res = parseTermListHtml(html);
    expect(res.current?.shortCode).toBe("20261");
    expect(res.terms.map((t) => t.shortCode)).toEqual(["20261", "20252"]);
  });

  it("parses getDataList and splits non-contiguous paired sections", () => {
    const body = JSON.stringify({
      total: 1,
      rows: [
        {
          kcmc: "高等数学",
          kcbh: "MATH101",
          jxcdmc: "教5-301(专用课室)",
          teaxms: "张三",
          xq: "1",
          zc: "1",
          jcdm: "01020506",
          pkrq: "2026-08-31",
          sknrjj: "极限&amp;连续",
          pkrs: "120",
        },
      ],
    });
    const page = parseDataListPageJson(body);
    expect(page.total).toBe(1);
    const norm = normalizeCourses(page.rows, term);
    expect(norm.courses).toHaveLength(2);
    expect(norm.courses[0]?.classroom).toBe("教5-301");
    expect(norm.courses[0]?.description).toBe("极限&连续");
    expect(norm.courses[0]?.startSection).toBe(1);
    expect(norm.courses[0]?.sectionCount).toBe(2);
    expect(norm.courses[1]?.startSection).toBe(5);
    expect(norm.courses[1]?.sectionCount).toBe(2);
  });

  it("parses xsAllKbList html using balanced JSON extractor", () => {
    const html = `<script>var kbxx = [ {"kcmc":"线性代数","kcbh":"M1","jcdm2":"3,4","zcs":"1,2,3","xq":"2","jxcdmcs":"教1-202","teaxms":"李四","jxbmc":"计科1"} ];</script>`;
    const rows = parseAllKbListHtml(html);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.courseName).toBe("线性代数");
    expect(rows[0]?.sectionsPaired).toBe(false);
    expect(rows[0]?.weeks).toEqual([1, 2, 3]);
  });

  it("parses class getKbRq, getFind cascade, and main page selects", () => {
    const kbRq = JSON.stringify([
      [{ kcmc: "操作系统", kcbh: "CS1", xq: "1", zc: "1", jcdm: "0102", jxcdmc: "教3-101", teaxms: "王五" }],
      [{ xqmc: "1", rq: "2026-08-31" }],
    ]);
    const parsed = parseClassGetKbRqJson(kbRq);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.weekDates).toEqual([{ week: 1, date: "2026-08-31" }]);

    const cascade = parseClassCascadeText(`rxnf^getFind:[{"dm":"116523137","mc":"计算机科学与技术25(5)"}]`);
    expect(cascade).toEqual([{ code: "116523137", name: "计算机科学与技术25(5)" }]);

    const meta = parseClassCascadeMainHtml(`
      <select id='xsyxdm'><option value=''>全部</option><option value='07'>计算机学院</option></select>
      <select id='rxnf'><option value='2025'>2025</option></select>
      <select id='zydm'><option value='0711'>计科</option></select>
    `);
    expect(meta.colleges).toEqual([{ code: "07", name: "计算机学院" }]);
  });

  it("parses exams with majority campus hint and double-dash time range", () => {
    const body = JSON.stringify({
      total: 2,
      rows: [
        { kcmc: "高数", kcbh: "M1", ksrq: "2027-01-10", kssj: "08:30--10:05", kscdmc: "教1-101", xqmc: "大学城校区" },
        { kcmc: "英语", kcbh: "E1", ksrq: "2027-01-12", kssj: "14:00--16:00", kscdmc: "教2-201", xqmc: "大学城" },
      ],
    });
    const res = parseExamsJson(body, term);
    expect(res.campusHint).toBe("UNIVERSITY_CITY");
    expect(res.exams[0]?.startTime).toBe("08:30");
    expect(res.exams[0]?.endTime).toBe("10:05");
  });

  it("marks and merges labor education patch without altering other courses", () => {
    const allBody = JSON.stringify({
      total: 2,
      rows: [
        { kcmc: "劳动教育", xnxqmc: "2025-2026学年第一学期", xnxqdm: "202501", zcj: "", cjjd: "", xf: "1.0" },
        { kcmc: "数据结构", xnxqmc: "2025-2026学年第一学期", xnxqdm: "202501", zcj: "90", cjjd: "4.0", xf: "3.0" },
      ],
    });
    const base = parseGradesJson(allBody);
    expect(base.needsLaborEducationPatch).toEqual(["202501"]);

    const patchBody = JSON.stringify({
      total: 2,
      rows: [
        { kcmc: "劳动教育", xnxqmc: "2025-2026学年第一学期", xnxqdm: "202501", zcj: "95", cjjd: "4.5", xf: "1.0" },
        { kcmc: "数据结构", xnxqmc: "2025-2026学年第一学期", xnxqdm: "202501", zcj: "50", cjjd: "0.0", xf: "3.0" },
      ],
    });
    const patchParsed = parseGradesJson(patchBody);
    const merged = mergeLaborEducationPatch(base.grades, patchParsed.grades, "202501");
    expect(merged.find((g) => g.courseName === "劳动教育")?.scoreText).toBe("95");
    expect(merged.find((g) => g.courseName === "劳动教育")?.gpa).toBe(4.5);
    expect(merged.find((g) => g.courseName === "数据结构")?.scoreText).toBe("90");
  });

  it("parses room roster html and backfills borrowed row names", () => {
    const rosterHtml = `
      <table>
        <tr><th class="js">教室</th></tr>
        <tr><th class="js">教3-101</th><td class="qk-011030101-0102"></td></tr>
        <tr><th class="js">教3-209</th><td class="qk-011030209-0102"></td></tr>
        <tr><th class="js">一楼大厅</th><td class="qk-011030001-0102"></td></tr>
      </table>`;
    const roster = parseRoomRosterHtml(rosterHtml);
    expect(roster).toEqual([
      { code: "011030101", name: "教3-101" },
      { code: "011030209", name: "教3-209" },
      { code: "011030001", name: "一楼大厅" },
    ]);
    const map = new Map(roster.map((r) => [r.code, r.name]));
    const usageJson = JSON.stringify({
      code: 0,
      data: [
        { jxcdmc: "教3-101", jxcddm: "011030101", kcmc: "计算机网络", jcdm: "0102", sytype: "1" },
        { jxcdmc: null, jxcddm: "011030209", kcmc: "", teaxms: "某老师", jcdm: "0607", sytype: "2" },
      ],
    });
    const usage = parseRoomUsageJson(usageJson, map);
    expect(usage.rows).toHaveLength(2);
    expect(usage.rows[1]?.room).toBe("教3-209");
    expect(usage.rows[1]?.usageType).toBe("BORROWED");
    expect(usage.unassigned).toHaveLength(0);
  });
});
