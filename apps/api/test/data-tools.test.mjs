import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  AGRI_MANDI_PRICES_PRICE_PAISE, AGRI_MANDI_PRICES_TOOL_ID,
  COMPLIANCE_DEADLINES_PRICE_PAISE, COMPLIANCE_DEADLINES_TOOL_ID,
  IDENTITY_VALIDATE_PRICE_PAISE, IDENTITY_VALIDATE_TOOL_ID,
  MARKETS_RATES_PRICE_PAISE, MARKETS_RATES_TOOL_ID,
  REGULATORY_UPDATES_PRICE_PAISE, REGULATORY_UPDATES_TOOL_ID,
  TOOL_REGISTRY_V1, validateRunReceiptV1, validateToolInputV1, validateToolResultV1,
} from "@agent-store/shared";
import {
  createDataWorkerDispatch, signGatewayRequest, verifyGatewaySignature,
} from "../dist/data-worker-client.js";

test("tool registry defines all 5 data tools with exact prices and max_units=1", () => {
  assert.equal(TOOL_REGISTRY_V1[IDENTITY_VALIDATE_TOOL_ID].unit_price_paise, IDENTITY_VALIDATE_PRICE_PAISE);
  assert.equal(TOOL_REGISTRY_V1[IDENTITY_VALIDATE_TOOL_ID].unit_price_paise, 10);
  assert.equal(TOOL_REGISTRY_V1[IDENTITY_VALIDATE_TOOL_ID].max_units, 1);
  assert.equal(TOOL_REGISTRY_V1[REGULATORY_UPDATES_TOOL_ID].unit_price_paise, REGULATORY_UPDATES_PRICE_PAISE);
  assert.equal(TOOL_REGISTRY_V1[REGULATORY_UPDATES_TOOL_ID].unit_price_paise, 50);
  assert.equal(TOOL_REGISTRY_V1[COMPLIANCE_DEADLINES_TOOL_ID].unit_price_paise, COMPLIANCE_DEADLINES_PRICE_PAISE);
  assert.equal(TOOL_REGISTRY_V1[COMPLIANCE_DEADLINES_TOOL_ID].unit_price_paise, 25);
  assert.equal(TOOL_REGISTRY_V1[MARKETS_RATES_TOOL_ID].unit_price_paise, MARKETS_RATES_PRICE_PAISE);
  assert.equal(TOOL_REGISTRY_V1[MARKETS_RATES_TOOL_ID].unit_price_paise, 10);
  assert.equal(TOOL_REGISTRY_V1[MARKETS_RATES_TOOL_ID].default_enabled, false);
  assert.equal(TOOL_REGISTRY_V1[AGRI_MANDI_PRICES_TOOL_ID].unit_price_paise, AGRI_MANDI_PRICES_PRICE_PAISE);
  assert.equal(TOOL_REGISTRY_V1[AGRI_MANDI_PRICES_TOOL_ID].unit_price_paise, 25);
  assert.equal(TOOL_REGISTRY_V1[AGRI_MANDI_PRICES_TOOL_ID].default_enabled, false);

  assert.equal(validateToolInputV1(IDENTITY_VALIDATE_TOOL_ID, { kind: "pan", value: "ABCDE1234F" }), true);
  assert.equal(validateToolInputV1(IDENTITY_VALIDATE_TOOL_ID, { kind: "pan", value: "ABCDE1234F", extra: true }), false);
  assert.equal(validateToolInputV1(AGRI_MANDI_PRICES_TOOL_ID, {}), false);
  assert.equal(validateToolInputV1(AGRI_MANDI_PRICES_TOOL_ID, { state: "Maharashtra", limit: 10 }), true);
});

test("HMAC request signing rejects missing, expired, tampered, and replayed nonces", () => {
  const secret = randomBytes(32).toString("hex");
  const seen = new Set();
  const claimNonce = n => {
    if (seen.has(n)) return false;
    seen.add(n);
    return true;
  };
  const now = 1_766_000_000;
  const headers = signGatewayRequest(secret, "GET", "/v1/validate/gstin/27AAAAA0000A1Z2", Buffer.alloc(0), "gateway-v1", String(now));

  assert.deepEqual(
    verifyGatewaySignature(secret, "GET", "/v1/validate/gstin/27AAAAA0000A1Z2", headers, Buffer.alloc(0), claimNonce, now),
    { ok: true },
  );
  // Replay with exact same nonce must be rejected.
  assert.deepEqual(
    verifyGatewaySignature(secret, "GET", "/v1/validate/gstin/27AAAAA0000A1Z2", headers, Buffer.alloc(0), claimNonce, now),
    { ok: false, reason: "nonce_replayed" },
  );
  // Expired timestamp must be rejected.
  assert.deepEqual(
    verifyGatewaySignature(secret, "GET", "/v1/validate/gstin/27AAAAA0000A1Z2", headers, Buffer.alloc(0), claimNonce, now + 301),
    { ok: false, reason: "timestamp_expired" },
  );
  // Tampered path must fail signature check.
  assert.deepEqual(
    verifyGatewaySignature(secret, "GET", "/v1/validate/gstin/27BBBBB0000B1Z2", headers, Buffer.alloc(0), claimNonce, now),
    { ok: false, reason: "signature_mismatch" },
  );
  // Missing headers must fail.
  assert.deepEqual(
    verifyGatewaySignature(secret, "GET", "/v1/validate/gstin/27AAAAA0000A1Z2", {}, Buffer.alloc(0), claimNonce, now),
    { ok: false, reason: "missing_auth_headers" },
  );
});

test("data worker client enforces freshness, 5xx, timeout, and closed schema checks", async () => {
  const secret = randomBytes(32).toString("hex");
  const makeDispatch = fetchImpl => createDataWorkerDispatch({
    baseUrl: "https://worker.example.test", hmacSecret: secret, timeoutMs: 200, fetchImpl,
  });

  // Fresh validate response accepted with verification_level=structural.
  const validDispatch = makeDispatch(async () => new Response(JSON.stringify({
    data: { kind: "pan", value: "ABCDE1234F", valid: true, checks: { format: true }, note: "Format only; PAN has no public checksum." },
    meta: { dataset: "validate_pan" },
  }), { status: 200 }));
  const okRes = await validDispatch(IDENTITY_VALIDATE_TOOL_ID, { kind: "pan", value: "ABCDE1234F" }, new AbortController().signal);
  assert.equal(okRes.outcome, "accepted");
  assert.equal(validateToolResultV1(IDENTITY_VALIDATE_TOOL_ID, okRes.result), true);
  assert.equal(okRes.result.verification_level, "structural");
  assert.equal(okRes.result.stale, false);

  // Stale regulatory response => zero-charge stale_data.
  const staleDispatch = makeDispatch(async () => new Response(JSON.stringify({
    data: { count: 0, window_days: 7, items: [] },
    meta: { stale: true, fetched_at: new Date().toISOString(), sources: ["https://rbi.org.in"] },
  }), { status: 200 }));
  assert.deepEqual(
    await staleDispatch(REGULATORY_UPDATES_TOOL_ID, {}, new AbortController().signal),
    { outcome: "failed", reason_codes: ["stale_data"] },
  );

  // Old fetched_at even if stale=false => zero-charge stale_data.
  const oldDispatch = makeDispatch(async () => new Response(JSON.stringify({
    data: { count: 0, window_days: 7, items: [] },
    meta: { stale: false, fetched_at: new Date(Date.now() - 12 * 3_600_000).toISOString(), sources: ["https://rbi.org.in"] },
  }), { status: 200 }));
  assert.deepEqual(
    await oldDispatch(REGULATORY_UPDATES_TOOL_ID, {}, new AbortController().signal),
    { outcome: "failed", reason_codes: ["stale_data"] },
  );

  // Upstream 5xx => zero-charge upstream_unavailable.
  const errDispatch = makeDispatch(async () => new Response("boom", { status: 503 }));
  assert.deepEqual(
    await errDispatch(REGULATORY_UPDATES_TOOL_ID, {}, new AbortController().signal),
    { outcome: "failed", reason_codes: ["upstream_unavailable"] },
  );

  // Timeout => zero-charge upstream_timeout.
  const slowDispatch = makeDispatch(async (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })));
  }));
  assert.deepEqual(
    await slowDispatch(REGULATORY_UPDATES_TOOL_ID, {}, new AbortController().signal),
    { outcome: "timed_out", reason_codes: ["upstream_timeout"] },
  );

  // Invalid receipt price/units rejected by validateRunReceiptV1.
  assert.equal(validateRunReceiptV1({
    run_id: "11111111-1111-4111-8111-111111111111",
    tool_id: IDENTITY_VALIDATE_TOOL_ID,
    version: 1,
    state: "succeeded",
    outcome: "accepted",
    hold_paise: 10,
    reserved_paise: 0,
    charged_paise: 10,
    released_paise: 0,
    billed_units: 1,
    result: okRes.result,
    result_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  }), true);
  assert.equal(validateRunReceiptV1({
    run_id: "11111111-1111-4111-8111-111111111111",
    tool_id: IDENTITY_VALIDATE_TOOL_ID,
    version: 1,
    state: "succeeded",
    outcome: "accepted",
    hold_paise: 50,
    reserved_paise: 0,
    charged_paise: 50,
    released_paise: 0,
    billed_units: 1,
    result: okRes.result,
    result_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  }), false);
});
