import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestHosts } from "../src/protocol/endpoints.js";
import { GdutService } from "../src/service/gdut-service.js";

describe("GdutService end-to-end with mock server", () => {
  let server: Server;
  let baseUrl: string;
  let dataDir: string;
  let loginCount = 0;
  let expireNextJxfw = false;
  let usageFetchCount = 0;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "gdut-mcp-test-"));
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      const path = url.pathname;
      const cookie = req.headers.cookie ?? "";

      if (path === "/new/ssoLogin" && !url.searchParams.has("ticket")) {
        res.writeHead(302, {
          Location: `${baseUrl}/authserver/login?service=${encodeURIComponent(`${baseUrl}/new/ssoLogin`)}`,
        });
        res.end();
        return;
      }

      if (path === "/authserver/login" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Set-Cookie": "JSESSIONID=auth-sid; Path=/authserver",
        });
        res.end(`
          <form id="pwdFromId" action="/authserver/login" method="post">
            <input type="hidden" name="execution" value="exec1">
            <input type="hidden" id="pwdEncryptSalt" value="xaOfScaw6epvgypH">
            <input type="hidden" name="password" value="">
            <input type="hidden" name="cllt" value="userNameLogin">
          </form>
          <script>var service = ["${baseUrl.replace(/\//g, "\\/")}\\/new\\/ssoLogin"];</script>
        `);
        return;
      }

      if (path === "/authserver/checkNeedCaptcha.htl") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`{"isNeed":false}`);
        return;
      }

      if (path === "/authserver/login" && req.method === "POST") {
        loginCount++;
        req.resume();
        req.on("end", () => {
          res.writeHead(302, {
            "Set-Cookie": "CASTGC=tgt-ok; Path=/",
            Location: `${baseUrl}/new/ssoLogin?ticket=ST-1`,
          });
          res.end();
        });
        return;
      }

      if (path === "/new/ssoLogin" && url.searchParams.has("ticket")) {
        res.writeHead(302, {
          "Set-Cookie": "JSESSIONID=jxfw-sid; Path=/",
          Location: `${baseUrl}/`,
        });
        res.end();
        return;
      }

      if (path === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html><body>jxfw home</body></html>");
        return;
      }

      if (path === "/personalInfo/common/getUserConf") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<select><option value='3120000001' selected>3120000001</option></select>`);
        return;
      }

      if (path === "/xsksap!ksapList.action") {
        if (expireNextJxfw) {
          expireNextJxfw = false;
          res.writeHead(302, { Location: `${baseUrl}/authserver/login` });
          res.end();
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`<select name="xnxqdm"><option value='202601' selected>2026-2027学年第一学期</option></select>`);
        return;
      }

      if (path === "/xsgrkbcx!getDataList.action") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            total: 1,
            rows: [
              {
                kcmc: "软件工程",
                kcbh: "SE1",
                jxcdmc: "教3-101",
                teaxms: "陈老师",
                xq: "4",
                zc: "17",
                jcdm: "0102",
                pkrq: "2026-12-24",
              },
            ],
          }),
        );
        return;
      }

      if (path === "/login/cas") {
        if (!cookie.includes("CASTGC=")) {
          res.writeHead(302, { Location: `${baseUrl}/login/openid` });
          res.end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Set-Cookie": "JSESSIONID=jwcwx-sid; Path=/free-class-room",
        });
        res.end("ok");
        return;
      }

      if (path === "/free-class-room/buildingData") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            code: 0,
            data: [{ jzwdm: "01101", jzwmc: "教学一号楼(城)", szxqdm: "01", xqmc: "大学城校区" }],
          }),
        );
        return;
      }

      if (path === "/free-class-room/classroom/01101") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(`
          <table>
            <tr><th class="js">教1-301</th><td class="qk-011010301-0102"></td></tr>
            <tr><th class="js">教1-304</th><td class="qk-011010304-0102"></td></tr>
            <tr><th class="js">大厅</th><td class="qk-011010001-0102"></td></tr>
            <tr><th class="js">会客室1</th><td class="qk-011010002-0102"></td></tr>
          </table>
        `);
        return;
      }

      if (path === "/free-class-room/classroomUsedData") {
        usageFetchCount++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            code: 0,
            data: [
              { jxcdmc: "教1-301", jxcddm: "011010301", kcmc: "数据库", jcdm: "0102", sytype: "1" },
            ],
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("caches session, performs single-flight relogin, and includes all-day free rooms + non-floor filters", async () => {
    const svc = new GdutService({
      dataDir,
      hosts: createTestHosts(baseUrl),
      todayProvider: () => "2026-12-24",
      nowTimeProvider: () => "09:00",
    });

    await svc.login("3120000001", "pw", { saveCredentials: true });
    expect(loginCount).toBe(1);

    const sched = await svc.getMySchedule({ range: "today" });
    expect(sched.sessions).toHaveLength(1);
    expect(sched.sessions[0]?.courseName).toBe("软件工程");
    expect(sched.sessions[0]?.startTime).toBe("08:30");
    expect(sched.fromCache).toBe(false);

    // Second call hits 24h cache
    const sched2 = await svc.getMySchedule({ range: "today" });
    expect(sched2.fromCache).toBe(true);

    // Expired jxfw session triggers single-flight silent re-login once
    expireNextJxfw = true;
    await svc.getTerms(true);
    expect(loginCount).toBe(2);

    // All-day free room 教1-304 appears even though classroomUsedData omits it
    const free = await svc.getFreeClassrooms({ building: "教学一号楼", sections: "1,2" });
    expect(free.matched).toBe(true);
    if (free.matched) {
      expect(free.freeRooms.map((r) => r.room)).toContain("教1-304");
      expect(free.freeRooms.find((r) => r.room === "教1-304")?.allDayFree).toBe(true);
      expect(free.freeRooms.map((r) => r.room)).not.toContain("教1-301");
      expect(free.fromCache).toBe(false);
    }
    expect(usageFetchCount).toBe(1);

    // Filtering non-floor room name hits cached usage without extra request
    const hall = await svc.getFreeClassrooms({ building: "教学一号楼", room: "会客室" });
    expect(hall.matched).toBe(true);
    if (hall.matched) {
      expect(hall.freeRooms.map((r) => r.room)).toEqual(["会客室1"]);
      expect(hall.fromCache).toBe(true);
    }
    expect(usageFetchCount).toBe(1);
  });
});
