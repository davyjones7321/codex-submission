# Agent Store (India)

First-party GST invoice extraction pilot (`in.gst_invoice.extract`) for Indian AP and ERP teams, exposed over Hono REST v1 and Streamable HTTP MCP (`search_tools`, `call_tool`, `get_balance`).

## Repository Structure

| Path | Description |
| --- | --- |
| `apps/api` | `@agent-store/api` — Hono REST v1 and Streamable HTTP MCP server, coordinator, payment/Razorpay handlers, owner auth, upload sealing, and worker clients (`src/data-worker-client.ts`, `src/invoice-worker.ts`, `src/python-adapter.ts`). |
| `apps/web` | `@agent-store/web` — Next.js 16 owner dashboard (`app/auth`, `app/checkout`, `app/gateway`, `app/owner`, interactive playground). |
| `packages/shared` | `@agent-store/shared` — Versioned contracts, AJV schemas, IST budget-date helpers, request digesting, and tool definitions (`src/tools-v1.ts`, `src/invoice-v1.ts`, `src/data-tools-v1.ts`, `src/mcp-v1.ts`, `src/rest-v1.ts`). |
| `workers/invoice` | Offline Python 3.13 GST invoice parser and OCR worker (`documents.py`, `evidence.py`, `extract.py`, `worker.py`). See [workers/invoice/README.md](workers/invoice/README.md). |
| `db/migrations` | Ordered PostgreSQL 17 migrations (`001_initial.sql` through `011_data_tools_and_sync_payloads.sql`). |
| `db/tests` | PostgreSQL schema, ledger, and row-level security test runner (`run-postgres.mjs`). |
| `docker/postgres` | Local Docker PostgreSQL initialization SQL (`01-init.sql`). |
| `scripts` | Local bootstrap (`setup-local.mjs`) and test-mode tenant seed (`seed-dev.mjs`). |
| `tests` | Root harness tests (`run-cycle.test.mjs`). |
| `.codex` | Three-agent cycle runner and evidence artifacts. |

## Prerequisites

- **Node.js** `24.15.x` (`>=24.15.0 <25`)
- **pnpm** `9.15.4`
- **PostgreSQL 17** — via Docker (`docker-compose.yml`) or a managed PostgreSQL 17 connection string in `.env`
- **Optional (for invoice OCR worker tests):** Python `3.13` with pinned requirements and Tesseract `eng.traineddata` (see [workers/invoice/README.md](workers/invoice/README.md)). If missing, root `pnpm build`, `pnpm typecheck`, and `pnpm test` print a warning and skip the worker checks.
- **Optional (for PostgreSQL test runner):** `initdb`, `pg_ctl`, and `psql` on `PATH`, or `POSTGRES_BIN` set to their directory.

## Local Setup

```bash
pnpm install --frozen-lockfile
pnpm setup:local
```

`pnpm setup:local` runs `scripts/setup-local.mjs` to:
1. Verify Node 24 and pnpm are installed.
2. Generate `.env` from `.env.example` with fresh random 64-character hex secrets (never overwrites an existing `.env`).
3. Create the private upload directory (`TRANSIENT_UPLOAD_DIR`, mode `0700` on POSIX).
4. Start PostgreSQL 17 via `docker compose` (initializing least-privilege roles from `docker/postgres/01-init.sql`).
5. Apply all ordered migrations in `db/migrations/`.

## Build, Seed, and Run

```bash
pnpm build
pnpm seed:dev
```

`pnpm seed:dev` runs in **test mode only** (refuses to run if `RAZORPAY_ENVIRONMENT=live`). It enables `in.gst_invoice.extract` admission, creates a dev tenant with a 10,000 paise (₹100.00) credit lot via `fund_purchase()`, and prints a working API key along with sample `curl` and MCP commands.

Start the API (loads `.env` via Node 24 `--env-file`):

```bash
node --env-file=.env apps/api/dist/server.js
```

Start the web dashboard in a separate terminal:

```bash
pnpm --filter @agent-store/web dev
```

Verify the running API:

```bash
curl -s http://127.0.0.1:3001/health
curl -s http://127.0.0.1:3001/health/db
curl -s -H "Authorization: Bearer <API_KEY>" http://127.0.0.1:3001/v1/tools
curl -s -H "Authorization: Bearer <API_KEY>" http://127.0.0.1:3001/v1/balance
```

## Scripts

| Command | Action |
| --- | --- |
| `pnpm build` | Builds all workspaces (`pnpm -r --if-present run build`). |
| `pnpm typecheck` | Runs TypeScript type checking with no emit across all workspaces. |
| `pnpm test` | Runs `tests/run-cycle.test.mjs`, all workspace test scripts, and `db/tests/run-postgres.mjs`. |
| `pnpm db:migrate` | Runs `node db/migrate.mjs` to apply ordered SQL migrations. |
| `pnpm setup:local` | Runs `scripts/setup-local.mjs` for local environment bootstrap. |
| `pnpm seed:dev` | Runs `scripts/seed-dev.mjs` to seed a test-mode dev tenant and API key. |

What the test gates require:
- `@agent-store/shared`, `@agent-store/web`, and `tests/run-cycle.test.mjs`: Node 24 + pnpm only.
- `@agent-store/api` and `db/tests/run-postgres.mjs`: PostgreSQL binaries (`initdb`, `pg_ctl`, `psql`) on `PATH` or via `POSTGRES_BIN`.
- `workers/invoice`: Python 3.13 (`INVOICE_PYTHON`), pinned `requirements.txt`, and `INVOICE_TESSDATA` pointing to the directory containing pinned `eng.traineddata`.

## Tool Catalogue in This Repo

- **Async invoice extraction** (`db/migrations/003_invoice_catalogue.sql`): `in.gst_invoice.extract` (250 paise per verified physical page, 1–5 pages).
- **Synchronous data tools** (`packages/shared/src/tools-v1.ts`, `db/migrations/011_data_tools_and_sync_payloads.sql`), invoked via HMAC-signed requests from `apps/api/src/data-worker-client.ts` using `X-AGW-Key-Id`, `X-AGW-Timestamp`, `X-AGW-Nonce`, and `X-AGW-Signature`:
  - `in.identity.validate` (10 paise, enabled)
  - `in.regulatory.updates` (50 paise, enabled)
  - `in.compliance.deadlines` (25 paise, enabled)
  - `in.markets.rates` (10 paise, disabled by default)
  - `in.agri.mandi_prices` (25 paise, disabled by default)

## Docker and Deployment Files

- `docker-compose.yml`: Local development/test PostgreSQL 17 only (not for production).
- `apps/api/Dockerfile`, `apps/web/Dockerfile`, `workers/invoice/Dockerfile`: Container definitions for each service.
- `render.yaml`: Render service manifest for `agent-store-api` (uses external managed PostgreSQL environment variables and keeps `RAZORPAY_ENVIRONMENT=test`).

## Documentation

- [evaluation-and-spec-1.md](evaluation-and-spec-1.md) — Executable specification.
- [DECISIONS.md](DECISIONS.md) — Architectural, payment, and compliance decisions.
- [AGENTS.md](AGENTS.md) — Development rules and three-agent cycle contract.
- [workers/invoice/README.md](workers/invoice/README.md) — Python 3.13 worker setup and pinned dependencies.
