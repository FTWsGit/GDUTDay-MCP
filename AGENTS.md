# AGENTS.md

`gdutday-mcp` is a standalone TypeScript MCP server (stdio) and CLI for GDUT personal planning.

## Documentation

Read these before changing architecture, caching, or school protocol code:
- `docs/architecture.md` — module layout, auth/session model, cache tiers, calendar & room filtering design, npm publishing.
- `docs/gdut-protocol.md` — `authserver`, `jxfw`, and `jwcwx` protocol contracts and live-verified quirks.

## Toolchain & Commands

- Node.js `>= 20` (ESM, strict TypeScript).
- Typecheck: `npm run typecheck`
- Tests (offline Vitest): `npm test`
- Build (`dist/cli.js`): `npm run build`
- Package preview: `npm pack --dry-run` (should contain only `LICENSE`, `README.md`, `package.json`, `dist/cli.js`, `dist/cli.js.map`).

## Hard Invariants

- Keep `stdout` strictly for MCP JSON-RPC frames in server mode; write prompts/errors to `stderr`.
- Never log or return passwords, AES ciphertexts, or cookie values (`get_auth_status` exposes cookie names/domains only).
- Never auto-retry when `checkNeedCaptcha.htl` returns `isNeed: true` or CAS reports a captcha/slider requirement.
- Keep `src/domain/` free of network, filesystem, and MCP SDK dependencies.
- Keep `src/storage/paths.ts` directory name as `gdut-mcp` unless migrating existing user caches deliberately.
- Do not include `docs/`, `AGENTS.md`, `src/`, or `tests/` in `package.json` `files`.
- Never commit `secrets.properties`, `.env*`, or local session/cache files.

## Git & Publishing Conventions

- Commit messages in English without AI co-author or generator trailers.
- Run `npm run typecheck && npm test && npm run build` before committing code changes.
- `package.json` sets `publishConfig.registry` to `https://registry.npmjs.org`, `access: "public"`, and `prepublishOnly`.
