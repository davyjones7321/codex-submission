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

## Data Worker tools & HMAC auth (Phase 2)

Five versioned synchronous data tools are registered in `packages/shared/src/tools-v1.ts` and seeded by `db/migrations/011_data_tools_and_sync_payloads.sql`:

| Tool ID | Price (paise) | Max units | Default status |
| --- | --- | --- | --- |
| `in.identity.validate` | 10 | 1 | Enabled (structural only; PAN has no documented public checksum) |
| `in.regulatory.updates` | 50 | 1 | Enabled (`<= 9h` freshness; stale = ₹0) |
| `in.compliance.deadlines` | 25 | 1 | Enabled |
| `in.markets.rates` | 10 | 1 | **Disabled** (`admission_enabled=false`) |
| `in.agri.mandi_prices` | 25 | 1 | **Disabled** (`admission_enabled=false`) |

### Security warning — public free Worker access is a metering bypass
> **Decision required (default: close paid endpoints):** If the upstream Cloudflare Worker exposes `/v1/validate/*`, `/v1/regulatory/*`, `/v1/calendar/*`, `/v1/rates/*`, or `/v1/mandi/*` publicly without authentication, callers can bypass Agent Store metering entirely. Close those paid endpoints on the Worker to signed gateway requests only (keep discovery docs such as `/health`, `/llms.txt`, and `/agent-card` public, or intentionally keep a strictly rate-limited free tier).

### Gateway HMAC signing headers
Every outbound call from `apps/api/src/data-worker-client.ts` includes:
- `X-AGW-Key-Id` (default `gateway-v1`)
- `X-AGW-Timestamp` (Unix seconds, ±300s skew window)
- `X-AGW-Nonce` (UUIDv4, single-use)
- `X-AGW-Signature` (lowercase hex `HMAC-SHA256(DATA_WORKER_HMAC_SECRET, method + "\n" + pathAndQuery + "\n" + sha256Hex(body) + "\n" + timestamp + "\n" + nonce + "\n" + keyId)`)

### Worker-side verification snippet (Cloudflare Worker)
Deploy this check in the Worker repo before paid endpoints (use a Durable Object or D1 atomic insert for `claimNonce`, not KV):

```ts
async function verifyGatewayHmac(req: Request, secret: string, claimNonce: (n: string) => Promise<boolean>) {
  const keyId = req.headers.get("X-AGW-Key-Id");
  const ts = req.headers.get("X-AGW-Timestamp");
  const nonce = req.headers.get("X-AGW-Nonce");
  const sig = req.headers.get("X-AGW-Signature");
  if (!keyId || !ts || !nonce || !sig || !/^\d{10}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) {
    return new Response("unauthorized", { status: 401 });
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300) {
    return new Response("timestamp_expired", { status: 401 });
  }
  const url = new URL(req.url);
  const body = new Uint8Array(await req.clone().arrayBuffer());
  const hashBuf = await crypto.subtle.digest("SHA-256", body);
  const bodyHash = [...new Uint8Array(hashBuf)].map(b => b.toString(16).padStart(2, "0")).join("");
  const msg = `${req.method.toUpperCase()}\n${url.pathname}${url.search}\n${bodyHash}\n${ts}\n${nonce}\n${keyId}`;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const sigBytes = new Uint8Array(sig.match(/.{2}/g)!.map(h => parseInt(h, 16)));
  if (!(await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(msg)))) {
    return new Response("invalid_signature", { status: 401 });
  }
  if (!(await claimNonce(nonce))) return new Response("nonce_replayed", { status: 401 });
  return null; // authorized
}
```
