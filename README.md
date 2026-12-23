# Agent Store (India)

First-party GST invoice extraction pilot (`in.gst_invoice.extract`) for Indian AP and ERP teams, exposed over Hono REST v1 and Streamable HTTP MCP (`search_tools`, `call_tool`, `get_balance`), with a Next.js owner dashboard and an offline Python 3.13 + Tesseract OCR invoice worker.

## Quick Start with Docker (Recommended)

Run the entire stack (**PostgreSQL 17 + migrations + API/Python OCR worker + Next.js web UI**) in one command with Docker:

```bash
docker compose up --build
```

Services started:
- **Web Dashboard:** http://localhost:3000
- **API & MCP Server:** http://localhost:3001
  - Health check: http://localhost:3001/health
  - Database check: http://localhost:3001/health/db
- **PostgreSQL 17:** `localhost:5432` (database `agent_store`, least-privilege roles initialized by `docker/postgres/01-init.sql`)

> **Note:** Default hex keys in `docker-compose.yml` are strictly for local development and testing. Override `CONTENT_ENCRYPTION_KEY`, `API_KEY_HMAC_KEY`, and `REQUEST_HMAC_KEY` via `.env` for anything beyond local testing.

To stop and clean up:

```bash
docker compose down          # stop containers (keeps database volume)
docker compose down -v       # stop containers and delete database volume
```

### Verify the Running Stack

```bash
curl -s http://127.0.0.1:3001/health
curl -s http://127.0.0.1:3001/health/db
```

To seed a test-mode tenant with a 10,000 paise (₹100.00) credit lot and print a working API key (requires Node 24 + pnpm locally while Postgres is running):

```bash
pnpm install --frozen-lockfile
pnpm seed:dev
```

Then test authenticated endpoints with the printed key:

```bash
curl -s -H "Authorization: Bearer <API_KEY>" http://127.0.0.1:3001/v1/tools
curl -s -H "Authorization: Bearer <API_KEY>" http://127.0.0.1:3001/v1/balance
```

## Run Locally Without Full Docker (Node + pnpm + Docker Postgres)

### Prerequisites
- **Node.js** `24.15.x` (`>=24.15.0 <25`)
- **pnpm** `9.15.4`
- **Docker** (for local PostgreSQL 17) — or your own PostgreSQL 17 connection string in `.env`
- **Optional (for invoice OCR worker tests):** Python `3.13` with pinned requirements and Tesseract `eng.traineddata` (see [workers/invoice/README.md](workers/invoice/README.md)). Missing prerequisites print a warning and skip worker checks.
- **Optional (for PostgreSQL test runner):** `initdb`, `pg_ctl`, and `psql` on `PATH`, or `POSTGRES_BIN` set to their directory.

### Setup and Run

```bash
pnpm install --frozen-lockfile
pnpm setup:local
pnpm build
pnpm seed:dev
```

`pnpm setup:local` verifies Node/pnpm, generates `.env` from `.env.example` with fresh random 64-character hex secrets, creates `TRANSIENT_UPLOAD_DIR`, starts PostgreSQL 17 via Docker Compose, and runs all migrations in `db/migrations/`.

Start the API and web dashboard in separate terminals:

```bash
# Terminal 1 — API
node --env-file=.env apps/api/dist/server.js

# Terminal 2 — Web Dashboard
pnpm --filter @agent-store/web dev
```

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
| `codex-evidence-pack` | Archived Codex cycle runs (20 runs: manifests, handoffs, evaluation reports, check logs, and git diffs). |
| `.codex` | Three-agent cycle runner (`run-cycle.ps1`) and report schema (`eval-report.schema.json`). |

## Scripts and Verification Gates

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

## Deployment Files

- `docker-compose.yml`: Full local dev/test stack (`postgres`, `migrate`, `api`, `web`).
- `apps/api/Dockerfile`, `apps/web/Dockerfile`, `workers/invoice/Dockerfile`: Service container definitions.
- `render.yaml`: Render service manifest for `agent-store-api` (expects external managed PostgreSQL env vars and keeps `RAZORPAY_ENVIRONMENT=test`).

## Documentation

- [evaluation-and-spec-1.md](evaluation-and-spec-1.md) — Executable specification.
- [DECISIONS.md](DECISIONS.md) — Architectural, payment, and compliance decisions.
- [AGENTS.md](AGENTS.md) — Development rules and three-agent cycle contract.
- [workers/invoice/README.md](workers/invoice/README.md) — Python 3.13 worker setup and pinned dependencies.
