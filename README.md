# Agent Store (India)

First-party GST invoice extraction pilot (`in.gst_invoice.extract`) for Indian AP and ERP teams, exposed over Hono REST v1 and Streamable HTTP MCP (`search_tools`, `call_tool`, `get_balance`).

The executable specification lives in [evaluation-and-spec-1.md](evaluation-and-spec-1.md). Architectural and compliance decisions are recorded in [DECISIONS.md](DECISIONS.md).

## Run locally

### Prerequisites
- **Node.js** `24.15.x` and **pnpm** `9.15.4`
- **Docker** (Desktop on Windows, Engine on Linux) for local PostgreSQL 17 — *or* a managed PostgreSQL 17 connection string in `.env`
- **Optional (for full invoice OCR worker):** Python `3.13` with pinned requirements and Tesseract `eng.traineddata` (see [workers/invoice/README.md](workers/invoice/README.md)). If Python 3.13 or OCR weights are missing, root `pnpm build`, `pnpm typecheck`, and `pnpm test` print a loud warning and skip the worker instead of failing.

### One-command setup
```bash
pnpm install --frozen-lockfile
pnpm setup:local
```

`pnpm setup:local` will:
1. Verify Node 24 and pnpm are installed.
2. Generate `.env` from `.env.example` with fresh random 64-character hex secrets (never overwrites an existing `.env`).
3. Create the private upload directory (`TRANSIENT_UPLOAD_DIR`, mode `0700` on POSIX).
4. Start PostgreSQL 17 via `docker compose` (with least-privilege login roles `agent_store_api`, `agent_store_coordinator`, and `agent_store_payments` created by `docker/postgres/01-init.sql`), or exit with exact fallback instructions if Docker is unavailable.
5. Run all ordered migrations in `db/migrations/`.

### Build, seed, and start API + Web
```bash
pnpm build
pnpm seed:dev
```

`pnpm seed:dev` runs in **test mode only** (refuses to run if `RAZORPAY_ENVIRONMENT=live`), enables `in.gst_invoice.extract` admission, creates a dev tenant with a 10,000 paise (₹100.00) credit lot via `fund_purchase()`, and prints a working API key plus `curl` and MCP commands.

Start the API (loads `.env` via Node 24 `--env-file`):
```bash
node --env-file=.env apps/api/dist/server.js
```

Start the web dashboard (separate terminal):
```bash
pnpm --filter @agent-store/web dev
```

Verify the running API with the printed key:
```bash
curl -s http://127.0.0.1:3001/health
curl -s -H "Authorization: Bearer <API_KEY>" http://127.0.0.1:3001/v1/tools
curl -s -H "Authorization: Bearer <API_KEY>" http://127.0.0.1:3001/v1/balance
```

### Run the full test suite
```bash
pnpm build
pnpm typecheck
pnpm test
```

What each gate needs:
- `packages/shared`, `apps/web`, and `tests/run-cycle.test.mjs`: Node 24 + pnpm only.
- `apps/api` integration tests and `db/tests/run-postgres.mjs`: PostgreSQL server/client binaries (`initdb`, `pg_ctl`, `psql`) on `PATH` or `POSTGRES_BIN` set to their directory.
- `workers/invoice` tests: Python 3.13 (`INVOICE_PYTHON` if `python3`/`python` is another version), pinned requirements from `workers/invoice/requirements.txt`, and `INVOICE_TESSDATA` pointing to pinned `eng.traineddata`. Missing prerequisites print a loud warning and skip cleanly.

> **Production note:** Local Docker PostgreSQL (`docker-compose.yml`) is strictly for development and testing. In production, use a managed external PostgreSQL 17 instance with automated backups and point-in-time recovery (PITR), separate strong role passwords, and full PA/CA/counsel sign-off before enabling live Razorpay collection (`RAZORPAY_LIVE_APPROVED` remains `false`).
