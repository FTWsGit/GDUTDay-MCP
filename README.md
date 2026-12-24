# gdutday-mcp

Standalone MCP server (stdio or Streamable HTTP with built-in single-user OAuth 2.1) for Guangdong University of Technology (GDUT) personal planning. Connects directly to `authserver.gdut.edu.cn`, `jxfw.gdut.edu.cn`, and `jwcwx.gdut.edu.cn` with local session and response caching.

## Requirements

- Node.js >= 20
- GDUT undergraduate unified authentication account

## CLI

```bash
# Save credentials and sign in (interactive, password masked)
npx gdutday-mcp login

# Check login state and cache status
npx gdutday-mcp status
npx gdutday-mcp status --probe

# Clear cached session (use --all to also remove saved credentials and cache)
npx gdutday-mcp logout

# Initialize single-user OAuth 2.1 config for remote HTTPS clients (e.g. Gemini Web)
npx gdutday-mcp oauth-init --issuer https://your-domain.example

# Run stateless Streamable HTTP MCP server behind a reverse proxy (Caddy/Nginx)
npx gdutday-mcp serve --http --host 127.0.0.1 --port 3000 --public-url https://your-domain.example
```

## MCP Client Configuration

```json
{
  "mcpServers": {
    "gdut": {
      "command": "npx",
      "args": ["-y", "gdutday-mcp"]
    }
  }
}
```

Optionally pass credentials via environment variables (overrides saved credentials):

- `GDUT_STUDENT_ID`: student ID
- `GDUT_PASSWORD`: unified auth password
- `GDUT_CAMPUS`: optional campus override (`大学城校区` / `东风路校区` / `龙洞校区` / `番禺校区`)
- `GDUT_MCP_DATA_DIR`: optional custom storage/cache directory

## Tools

- `get_my_schedule` — personal schedule mapped to real dates and clock times
- `search_classes` — search class codes (`bjdm`) by keyword, college, or grade
- `get_class_schedule` — class schedule mapped to real dates and clock times
- `get_exams` — exam list with countdown days, venues, and campus hint
- `get_grades` — grades, GPA summaries, and automatic labor-education re-query patch
- `get_free_classrooms` — free rooms in a building (including all-day free rooms via roster) or full-day schedule for a room name
- `get_auth_status` — login state, cookie domain summary (never values), and cache directory

## Caching

- 30 days: term list, building list, building room rosters, class directory
- 24 hours: personal/class schedules, exams, grades, and on-demand room occupancy (current week + next week only)
- Pass `force_refresh: true` to bypass cache on query tools.
