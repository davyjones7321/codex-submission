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

test("in.identity.validate maps live Worker fixture shape for GSTIN, PAN, and IFSC (valid + invalid)", async () => {
  const secret = randomBytes(32).toString("hex");
  const fixtures = [
    {
      name: "gstin valid",
      input: { kind: "gstin", value: "27aapfu0939f1zv" },
      body: {
        data: {
          input: "27aapfu0939f1zv",
          normalized: "27AAPFU0939F1ZV",
          valid: true,
          checks: { format_ok: true, state_code_recognized: true, embedded_pan_ok: true, checksum_ok: true },
          decoded: {
            state_code: "27",
            state_name: "Maharashtra",
            pan: "AAPFU0939F",
            pan_entity_type: "Firm / Limited Liability Partnership",
            entity_number: "1",
            check_digit: "V",
          },
          expected_check_digit: "V",
          note: "valid=true means the GSTIN is structurally correct.",
        },
        meta: { dataset: "validate_gstin", computed: true, fresh_data_required: false },
      },
      assertData: d => {
        assert.equal(d.kind, "gstin");
        assert.equal(d.value, "27AAPFU0939F1ZV");
        assert.equal(d.valid, true);
        assert.equal(d.state_code, "27");
        assert.equal(d.state_name, "Maharashtra");
        assert.equal(d.pan, "AAPFU0939F");
        assert.equal(d.entity_type, "Firm / Limited Liability Partnership");
        assert.equal(d.checks.checksum_ok, true);
      },
    },
    {
      name: "gstin invalid checksum",
      input: { kind: "gstin", value: "27AAPFU0939F1ZW" },
      body: {
        data: {
          input: "27AAPFU0939F1ZW",
          normalized: "27AAPFU0939F1ZW",
          valid: false,
          checks: { format_ok: true, state_code_recognized: true, embedded_pan_ok: true, checksum_ok: false },
          decoded: {
            state_code: "27",
            state_name: "Maharashtra",
            pan: "AAPFU0939F",
            pan_entity_type: "Firm / Limited Liability Partnership",
            entity_number: "1",
            check_digit: "W",
          },
          expected_check_digit: "V",
          note: "valid=true means the GSTIN is structurally correct.",
        },
        meta: { dataset: "validate_gstin", computed: true, fresh_data_required: false },
      },
      assertData: d => {
        assert.equal(d.kind, "gstin");
        assert.equal(d.valid, false);
        assert.equal(d.checks.checksum_ok, false);
        assert.equal(d.checks.expected_check_digit, "V");
        assert.match(d.reason, /expected V/);
      },
    },
    {
      name: "pan valid",
      input: { kind: "pan", value: "abcpe1234f" },
      body: {
        data: {
          input: "abcpe1234f",
          normalized: "ABCPE1234F",
          valid: true,
          decoded: { entity_type_code: "P", entity_type: "Individual / Person", name_initial: "E" },
          note: "PAN has no public checksum.",
        },
        meta: { dataset: "validate_pan", computed: true, fresh_data_required: false },
      },
      assertData: d => {
        assert.equal(d.kind, "pan");
        assert.equal(d.value, "ABCPE1234F");
        assert.equal(d.valid, true);
        assert.equal(d.entity_type, "Individual / Person");
        assert.equal(d.checks.format_ok, true);
        assert.equal(d.checks.entity_type_code, "P");
      },
    },
    {
      name: "pan invalid",
      input: { kind: "pan", value: "ABCXE1234F" },
      body: {
        data: {
          input: "ABCXE1234F",
          normalized: "ABCXE1234F",
          valid: false,
          decoded: null,
          note: "PAN has no public checksum.",
        },
        meta: { dataset: "validate_pan", computed: true, fresh_data_required: false },
      },
      assertData: d => {
        assert.equal(d.kind, "pan");
        assert.equal(d.valid, false);
        assert.equal(d.checks.format_ok, false);
      },
    },
    {
      name: "ifsc valid",
      input: { kind: "ifsc", value: "sbin0001234" },
      body: {
        data: {
          input: "sbin0001234",
          normalized: "SBIN0001234",
          valid: true,
          decoded: { bank_code: "SBIN", bank_name: "State Bank of India", branch_code: "001234" },
          note: "Structural IFSC check only.",
        },
        meta: { dataset: "validate_ifsc", computed: true, fresh_data_required: false },
      },
      assertData: d => {
        assert.equal(d.kind, "ifsc");
        assert.equal(d.value, "SBIN0001234");
        assert.equal(d.valid, true);
        assert.equal(d.bank_code, "SBIN");
        assert.equal(d.branch_code, "001234");
        assert.equal(d.checks.format_ok, true);
      },
    },
    {
      name: "ifsc invalid",
      input: { kind: "ifsc", value: "SBIN1001234" },
      body: {
        data: {
          input: "SBIN1001234",
          normalized: "SBIN1001234",
          valid: false,
          decoded: null,
          note: "Structural IFSC check only.",
        },
        meta: { dataset: "validate_ifsc", computed: true, fresh_data_required: false },
      },
      assertData: d => {
        assert.equal(d.kind, "ifsc");
        assert.equal(d.valid, false);
        assert.equal(d.checks.format_ok, false);
      },
    },
  ];

  for (const fx of fixtures) {
    const dispatch = createDataWorkerDispatch({
      baseUrl: "https://worker.example.test",
      hmacSecret: secret,
      fetchImpl: async () => new Response(JSON.stringify(fx.body), { status: 200 }),
    });
    const res = await dispatch(IDENTITY_VALIDATE_TOOL_ID, fx.input, new AbortController().signal);
    assert.equal(res.outcome, "accepted", `${fx.name} should be accepted`);
    assert.equal(validateToolResultV1(IDENTITY_VALIDATE_TOOL_ID, res.result), true, `${fx.name} should validate`);
    assert.equal(res.result.verification_level, "structural");
    assert.equal(res.result.stale, false);
    fx.assertData(res.result.data);
  }

  // Malformed response missing valid/kind => result_not_verified (0 charge).
  const badDispatch = createDataWorkerDispatch({
    baseUrl: "https://worker.example.test",
    hmacSecret: secret,
    fetchImpl: async () => new Response(JSON.stringify({ data: {} }), { status: 200 }),
  });
  assert.deepEqual(
    await badDispatch(IDENTITY_VALIDATE_TOOL_ID, { kind: "gstin", value: "" }, new AbortController().signal),
    { outcome: "failed", reason_codes: ["result_not_verified"] },
  );
});
