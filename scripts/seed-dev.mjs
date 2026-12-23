import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const envPath = join(rootDir, ".env");

function loadEnv() {
  const merged = { ...process.env };
  if (existsSync(envPath)) {
    for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const k = line.slice(0, eq).trim();
      if (!(k in merged)) merged[k] = line.slice(eq + 1).trim();
    }
  }
  return merged;
}

const env = loadEnv();
if (env.RAZORPAY_ENVIRONMENT === "live") {
  console.error("REFUSED: scripts/seed-dev.mjs is for test/dev mode only (RAZORPAY_ENVIRONMENT=live).");
  process.exit(1);
}

const connectionString = env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL;
if (!connectionString) {
  console.error("ERROR: Missing MIGRATION_DATABASE_URL (or DATABASE_URL). Run `pnpm setup:local` or set it in .env.");
  process.exit(1);
}
const apiKeyHex = env.API_KEY_HMAC_KEY;
if (!apiKeyHex || !/^[a-fA-F0-9]{64}$/.test(apiKeyHex)) {
  console.error("ERROR: Missing or invalid 64-char hex API_KEY_HMAC_KEY in environment or .env.");
  process.exit(1);
}

const require = createRequire(join(rootDir, "apps/api/package.json"));
const pg = require("pg");
const apiKeySecret = Buffer.from(apiKeyHex, "hex");
const TOOL_ID = "in.gst_invoice.extract";
const ENABLED_DATA_TOOLS = [
  "in.identity.validate",
  "in.regulatory.updates",
  "in.compliance.deadlines",
];
const ALL_ALLOWED_TOOLS = [TOOL_ID, ...ENABLED_DATA_TOOLS];

function keyDigest(token) {
  return createHmac("sha256", apiKeySecret).update("api-key:v1\0").update(token).digest();
}

const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
await client.connect();

try {
  await client.query("UPDATE tool_versions SET admission_enabled = true WHERE tool_id = ANY($1::text[])", [ALL_ALLOWED_TOOLS]);
  await client.query(
    "UPDATE tool_versions SET admission_enabled = false WHERE tool_id = ANY($1::text[])",
    [["in.markets.rates", "in.agri.mandi_prices"]],
  );

  const accountId = randomUUID();
  const ownerSubject = "dev-owner";
  const prefix = randomBytes(8).toString("hex");
  const token = `${prefix}.${randomBytes(32).toString("base64url")}`;
  const digest = keyDigest(token);

  await client.query("BEGIN");
  await client.query("SELECT set_config('app.account_id', $1, true)", [accountId]);
  await client.query(
    "INSERT INTO accounts (id, legal_name, billing_state, daily_cap_paise) VALUES ($1, 'Dev Local Tenant', '27', 5000)",
    [accountId],
  );
  await client.query("INSERT INTO members VALUES ($1, $2, 'owner')", [accountId, ownerSubject]);

  const { rows: [order] } = await client.query(
    `INSERT INTO orders (account_id, owner_subject, request_key, request_hmac, pack_version, net_paise, tax_paise, gross_paise,
       tax_snapshot, billing_snapshot_ciphertext, currency, state, provider, merchant_id, environment, merchant_order_id)
     VALUES ($1, $2, gen_random_uuid(), $3, 'usage_100_v1', 10000, 1800, 11800, '{}', $4, 'INR',
       'created', 'razorpay', 'dev-local', 'test', gen_random_uuid()::text)
     RETURNING id`,
    [accountId, ownerSubject, randomBytes(32), randomBytes(32)],
  );
  const { rows: [payment] } = await client.query(
    `INSERT INTO payments (account_id, order_id, provider, merchant_id, environment, provider_payment_id,
       amount_paise, currency, provider_status, captured_at)
     VALUES ($1, $2, 'razorpay', 'dev-local', 'test', gen_random_uuid()::text, 11800, 'INR', 'captured', clock_timestamp())
     RETURNING id`,
    [accountId, order.id],
  );
  await client.query("SELECT fund_purchase($1, $2)", [accountId, payment.id]);

  await client.query(
    `INSERT INTO api_keys (account_id, public_prefix, secret_hmac, scopes, allowed_tool_ids, call_cap_paise, daily_cap_paise)
     VALUES ($1, $2, $3, $4, $5, 1250, 5000)`,
    [accountId, prefix, digest, ["uploads:write", "tools:run", "runs:read", "balance:read", "usage:read"], ALL_ALLOWED_TOOLS],
  );
  await client.query("COMMIT");

  const apiUrl = `http://127.0.0.1:${env.PORT ?? "3001"}`;
  console.log("\n=== Dev tenant seeded (TEST MODE ONLY) ===");
  console.log(`Account ID : ${accountId}`);
  console.log(`Owner      : ${ownerSubject}`);
  console.log(`Credit Lot : 10,000 paise (INR 100.00 net, daily cap 5,000 paise)`);
  console.log(`API Key    : ${token}`);
  console.log("\nExample calls:");
  console.log(`  curl -s ${apiUrl}/health`);
  console.log(`  curl -s -H "Authorization: Bearer ${token}" ${apiUrl}/v1/tools`);
  console.log(`  curl -s -H "Authorization: Bearer ${token}" ${apiUrl}/v1/balance`);
  console.log("\nExample MCP call (get_balance):");
  console.log(`  curl -s -X POST ${apiUrl}/mcp \\`);
  console.log(`    -H "Authorization: Bearer ${token}" \\`);
  console.log(`    -H "Content-Type: application/json" \\`);
  console.log(`    -H "Accept: application/json, text/event-stream" \\`);
  console.log(`    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_balance","arguments":{}}}'`);
} catch (error) {
  try { await client.query("ROLLBACK"); } catch {}
  throw error;
} finally {
  await client.end();
}
