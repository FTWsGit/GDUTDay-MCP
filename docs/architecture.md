# Architecture

`gdutday-mcp` is a standalone MCP server (stdio or stateless Streamable HTTP with built-in single-user OAuth 2.1) for Guangdong University of Technology (GDUT) personal planning. It connects directly to GDUT web endpoints with zero backend proxy and caches sessions and API responses locally.

## 1. Module Layout & Dependency Direction

```text
src/cli.ts              CLI entry (serve [--http] / oauth-init / login / status / logout / help)
src/http/               http-server.ts (Streamable HTTP + routes), oauth.ts (single-user OAuth 2.1)
src/server.ts           MCP tool registration (7 tools, concise schemas)
   │
   ▼
src/service/
   gdut-service.ts      Session orchestration, single-flight relogin, caching, queries
   │
   ├── src/storage/     paths.ts, cache-policy.ts, store.ts (atomic JSON files)
   ├── src/protocol/    endpoints.ts, crypto.ts, form.ts, headers.ts, cookies.ts,
   │                    http.ts, json-extractor.ts, auth.ts, jxfw.ts, jwcwx.ts, freeroom.ts
   └── src/domain/      models.ts, sections.ts, normalizer.ts, timetable.ts, calendar.ts
src/errors.ts           Typed GdutError codes shared across layers
```

Rules:
- `src/domain/` stays pure (no network, no filesystem, no MCP SDK).
- `src/protocol/` accepts injectable `GdutHosts` (`createProductionHosts()` / `createTestHosts(baseUrl)`) so every HTTP flow can be tested offline against a local `node:http` server.
- `src/server.ts` stays thin: parse Zod inputs, delegate to `GdutService`, return compact JSON text or `GdutError.toPublicJson()`.

## 2. Authentication, Session & Security Boundaries

- **MVP auth**: Unified CAS authentication (`authserver.gdut.edu.cn`) only; no captcha-solving or direct-login fallback.
- **Credential resolution**: Environment variables (`GDUT_STUDENT_ID`, `GDUT_PASSWORD`, `GDUT_CAMPUS`) override locally saved `credentials.json` (written by `gdutday-mcp login`, skipped with `--no-save-credentials`).
- **Session persistence**: `session.json` stores cookies across `authserver.gdut.edu.cn`, `jxfw.gdut.edu.cn`, and `jwcwx.gdut.edu.cn` along with `studentId`, `userType`, and detected/configured `campus`. After every successful request batch, rotated cookies are written back atomically (`0o600` on POSIX, directory `0o700`).
- **Single-flight re-login**: `GdutService.reloginPromise` serializes silent re-login so parallel MCP tool calls encountering `SESSION_EXPIRED` trigger at most one CAS login. `CAPTCHA_REQUIRED` is never retried.
- **jwcwx SSO reuse**: `withJwcwxSession` first tries passwordless TGT exchange via `/login/cas`; only if the TGT itself expired does it perform a single-flight CAS re-login.
- **Logging & stdio discipline**:
  - Never print passwords, ciphertexts, or cookie values (`get_auth_status` returns domain-to-cookie-name maps only).
  - In stdio server mode, `stdout` is strictly reserved for MCP JSON-RPC frames; all errors/prompts go to `stderr`.
- **Storage path**: `GDUT_MCP_DATA_DIR` > Windows `%LOCALAPPDATA%\gdut-mcp` > POSIX `$XDG_CACHE_HOME/gdut-mcp` or `~/.cache/gdut-mcp`. (Directory name remains `gdut-mcp` to preserve existing cached logins.)

## 3. Caching Strategy

Stored as individual atomic JSON envelopes `{ cachedAt, ttlMs, data }` under `<dataDir>/cache/` (`src/storage/store.ts`, `src/storage/cache-policy.ts`). Zero native SQLite dependency.

| Tier | TTL | Keys | Notes |
| --- | --- | --- | --- |
| Long | 30 days | `terms`, `buildings`, `roster-<jzwdm>`, `class-meta`, `classes-<xnxqdm>` | Mostly static catalogs |
| Medium | 24 hours | `my-schedule-<xnxqdm>`, `class-schedule-<xnxqdm>-<bjdm>`, `exams-<xnxqdm>`, `grades-<xnxqdm\|all>` | Supports offline planning during maintenance |
| Medium (windowed) | 24 hours | `room-usage-<jzwdm>-<YYYY-MM-DD>` | Lazy on-demand: 1 GET per `(building, date)`. Only cached when date falls in current week Mon through next week Sun; expired or out-of-window files are auto-pruned on read/write |

All query tools accept `force_refresh: true` to bypass cache.

## 4. Calendar, Timetable & Free Classroom Filtering

- **Semester start resolution** (`src/domain/calendar.ts`):
  1. Derived mode (earliest tie-break) from `pkrq` (personal `getDataList`) or `rows[1]` week dates (class `getKbRq`) using `date - (week - 1) * 7 - (dayOfWeek - 1)`.
  2. Built-in `KNOWN_SEMESTER_STARTS` table (`20251`, `20252`, `20261`).
  3. Heuristic guess (first Monday of Sept for semester 1; Monday of Feb 24 week for semester 2).
- `TermCalendar.weekOf` uses `Math.floor(days / 7) + 1` so dates before week 1 return `<= 0` rather than truncating toward zero.
- **Campus timetable** (`src/domain/timetable.ts`): 14-period clock schedules for `UNIVERSITY_CITY`, `DONGFENG_ROAD`/`LONGDONG`, and `PANYU` (`UNKNOWN` falls back to `UNIVERSITY_CITY`). Powers schedule clock times and `get_free_classrooms` `time_range` (`"now"` or `"HH:mm-HH:mm"`).
- **Free classrooms without rigid `floor` param**: Real GDUT building rosters include non-floor rooms (`图书馆二楼`, `工二学术报告厅`, `教1-209(绘图)`, `教1-339(智慧教室)`, `教1-503B`, halls, meeting rooms). Instead of a `floor` parameter, `get_free_classrooms` accepts a general `room` substring filter and unions the 30-day building roster with occupied rows so all-day free rooms never disappear.

## 5. Testing, Build & Publishing

- **Build**: `tsup` bundles `src/cli.ts` to single-file ESM `dist/cli.js` (with `#!/usr/bin/env node` banner); `@modelcontextprotocol/sdk`, `zod`, and `cheerio` remain external dependencies for clean npm installs.
- **Tests**: Vitest offline suite (`tests/*.test.ts`) covering AES golden vector, form encoding, cookie jar rules, CAS parser, jxfw/jwcwx parsers, live protocol quirks, calendar/timetable math, mock-server caching/relogin, and MCP `InMemoryTransport` registration.
- **Publish**:
  - `package.json` locks `publishConfig.registry` to `https://registry.npmjs.org`, `access: "public"`, and runs `prepublishOnly` (`typecheck && test && build`).
  - `files` is restricted to `["dist", "README.md", "LICENSE"]`, so `docs/`, `AGENTS.md`, `tests/`, and `src/` are excluded from the published tarball.
