import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  AGRI_MANDI_MAX_AGE_HOURS, AGRI_MANDI_PRICES_TOOL_ID,
  COMPLIANCE_DEADLINES_TOOL_ID, DATA_RESULT_MAX_BYTES,
  IDENTITY_VALIDATE_TOOL_ID, MARKETS_RATES_MAX_AGE_HOURS, MARKETS_RATES_TOOL_ID,
  REGULATORY_MAX_AGE_HOURS, REGULATORY_UPDATES_TOOL_ID,
  validateToolResultV1,
} from "@agent-store/shared";
import type {
  AgriMandiPricesInputV1, ComplianceDeadlinesInputV1,
  IdentityValidateInputV1, RegulatoryUpdatesInputV1,
} from "@agent-store/shared";
import type { Completion } from "./coordinator.js";

export interface DataWorkerConfig {
  baseUrl: string;
  hmacSecret: string;
  keyId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SignedRequestHeaders {
  "X-AGW-Key-Id": string;
  "X-AGW-Timestamp": string;
  "X-AGW-Nonce": string;
  "X-AGW-Signature": string;
}

export const HMAC_MAX_SKEW_SECONDS = 300;

function canonicalSigningInput(method: string, pathAndQuery: string, bodyBytes: Buffer, timestamp: string, nonce: string, keyId: string): string {
  const bodyHash = createHash("sha256").update(bodyBytes).digest("hex");
  return `${method.toUpperCase()}\n${pathAndQuery}\n${bodyHash}\n${timestamp}\n${nonce}\n${keyId}`;
}

export function signGatewayRequest(
  secret: string,
  method: string,
  pathAndQuery: string,
  bodyBytes: Buffer = Buffer.alloc(0),
  keyId = "gateway-v1",
  timestamp = String(Math.floor(Date.now() / 1000)),
  nonce = randomUUID(),
): SignedRequestHeaders {
  const payload = canonicalSigningInput(method, pathAndQuery, bodyBytes, timestamp, nonce, keyId);
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return {
    "X-AGW-Key-Id": keyId,
    "X-AGW-Timestamp": timestamp,
    "X-AGW-Nonce": nonce,
    "X-AGW-Signature": sig,
  };
}

/**
 * Reference verifier matching the Worker-side check documented in README.md.
 * `claimNonce` must atomically return true only the first time a nonce is seen.
 */
export function verifyGatewaySignature(
  secret: string,
  method: string,
  pathAndQuery: string,
  headers: Partial<Record<string, string | undefined>>,
  bodyBytes: Buffer = Buffer.alloc(0),
  claimNonce: (nonce: string) => boolean,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
): { ok: true } | { ok: false; reason: string } {
  const keyId = headers["x-agw-key-id"] ?? headers["X-AGW-Key-Id"];
  const timestamp = headers["x-agw-timestamp"] ?? headers["X-AGW-Timestamp"];
  const nonce = headers["x-agw-nonce"] ?? headers["X-AGW-Nonce"];
  const signature = headers["x-agw-signature"] ?? headers["X-AGW-Signature"];
  if (!keyId || !timestamp || !nonce || !signature) return { ok: false, reason: "missing_auth_headers" };
  if (!/^\d{10}$/.test(timestamp)) return { ok: false, reason: "invalid_timestamp" };
  const skew = Math.abs(nowEpochSeconds - Number(timestamp));
  if (skew > HMAC_MAX_SKEW_SECONDS) return { ok: false, reason: "timestamp_expired" };
  if (!/^[0-9a-f]{64}$/.test(signature)) return { ok: false, reason: "invalid_signature_format" };
  const expected = createHmac("sha256", secret)
    .update(canonicalSigningInput(method, pathAndQuery, bodyBytes, timestamp, nonce, keyId))
    .digest("hex");
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) {
    return { ok: false, reason: "signature_mismatch" };
  }
  if (!claimNonce(nonce)) return { ok: false, reason: "nonce_replayed" };
  return { ok: true };
}

function buildWorkerPath(toolId: string, payload: unknown): string {
  switch (toolId) {
    case IDENTITY_VALIDATE_TOOL_ID: {
      const p = payload as IdentityValidateInputV1;
      return `/v1/validate/${encodeURIComponent(p.kind)}/${encodeURIComponent(p.value)}`;
    }
    case REGULATORY_UPDATES_TOOL_ID: {
      const p = payload as RegulatoryUpdatesInputV1;
      const qs = new URLSearchParams();
      if (p.source) qs.set("source", p.source);
      if (p.kind) qs.set("kind", p.kind);
      if (p.q) qs.set("q", p.q);
      if (p.days !== undefined) qs.set("days", String(p.days));
      if (p.limit !== undefined) qs.set("limit", String(p.limit));
      const q = qs.toString();
      return q ? `/v1/regulatory/recent?${q}` : "/v1/regulatory/recent";
    }
    case COMPLIANCE_DEADLINES_TOOL_ID: {
      const p = payload as ComplianceDeadlinesInputV1;
      if (p.date) return `/v1/calendar/fiscal-year?date=${encodeURIComponent(p.date)}`;
      const qs = new URLSearchParams();
      if (p.month) qs.set("month", p.month);
      if (p.category) qs.set("category", p.category);
      const q = qs.toString();
      return q ? `/v1/calendar/deadlines?${q}` : "/v1/calendar/deadlines";
    }
    case MARKETS_RATES_TOOL_ID:
      return "/v1/rates/latest";
    case AGRI_MANDI_PRICES_TOOL_ID: {
      const p = payload as AgriMandiPricesInputV1;
      const qs = new URLSearchParams({ state: p.state });
      if (p.commodity) qs.set("commodity", p.commodity);
      if (p.district) qs.set("district", p.district);
      if (p.market) qs.set("market", p.market);
      if (p.limit !== undefined) qs.set("limit", String(p.limit));
      return `/v1/mandi/prices?${qs.toString()}`;
    }
    default:
      throw new Error(`Unsupported sync data tool: ${toolId}`);
  }
}

function isTooOld(fetchedAt: unknown, maxAgeHours: number): boolean {
  if (typeof fetchedAt !== "string") return true;
  const parsed = Date.parse(fetchedAt);
  if (!Number.isFinite(parsed)) return true;
  return Date.now() - parsed > maxAgeHours * 3_600_000;
}

function toUtcIso(value: unknown): string {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) {
    return new Date(Date.parse(value)).toISOString();
  }
  return new Date().toISOString();
}

function sourceString(meta: Record<string, unknown>, fallback: string): string {
  if (Array.isArray(meta.sources) && meta.sources.length > 0) {
    return meta.sources.filter((s): s is string => typeof s === "string").join(", ").slice(0, 512) || fallback;
  }
  if (typeof meta.source === "string" && meta.source.trim()) return meta.source.slice(0, 512);
  return fallback;
}

function normalizeResponse(toolId: string, body: Record<string, unknown>, payload?: unknown): Completion {
  const data = (body.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
  const meta = (body.meta && typeof body.meta === "object" ? body.meta : {}) as Record<string, unknown>;

  let result: unknown;
  switch (toolId) {
    case IDENTITY_VALIDATE_TOOL_ID: {
      const req = (payload && typeof payload === "object" ? payload : {}) as Partial<IdentityValidateInputV1>;
      const dataset = typeof meta.dataset === "string" && meta.dataset.startsWith("validate_")
        ? meta.dataset.slice("validate_".length)
        : undefined;
      const kind = data.kind ?? dataset ?? req.kind;
      const value = data.value ?? data.normalized ?? data.input ?? req.value;
      const valid = typeof data.valid === "boolean" ? data.valid : Boolean(data.valid);
      const note = typeof data.note === "string" && data.note.trim()
        ? data.note.slice(0, 512)
        : "Structural validation only. PAN has no documented public checksum. Not a registry lookup.";

      const checks: Record<string, boolean | string | null> = {};
      if (data.checks && typeof data.checks === "object" && !Array.isArray(data.checks)) {
        for (const [k, v] of Object.entries(data.checks as Record<string, unknown>)) {
          if (typeof v === "boolean" || v === null) checks[k] = v;
          else if (typeof v === "string") checks[k] = v.slice(0, 128);
        }
      } else {
        checks.format_ok = valid;
      }

      const decoded = (data.decoded && typeof data.decoded === "object" && !Array.isArray(data.decoded))
        ? data.decoded as Record<string, unknown>
        : {};
      if (typeof decoded.entity_type_code === "string") {
        checks.entity_type_code = decoded.entity_type_code.slice(0, 128);
      }
      if (typeof data.expected_check_digit === "string" && !checks.checksum_ok && valid === false) {
        checks.expected_check_digit = data.expected_check_digit.slice(0, 128);
      }

      const mapped: Record<string, unknown> = {
        kind,
        value: typeof value === "string" ? value.slice(0, 40) : value,
        valid,
        checks,
        note,
      };
      if (typeof data.reason === "string" && data.reason.trim()) {
        mapped.reason = data.reason.slice(0, 256);
      } else if (valid === false && typeof data.expected_check_digit === "string" && checks.checksum_ok === false) {
        mapped.reason = `Invalid check digit (expected ${data.expected_check_digit.slice(0, 8)})`;
      }

      const stateCode = data.state_code ?? decoded.state_code;
      const stateName = data.state_name ?? decoded.state_name;
      const entityType = data.entity_type ?? decoded.entity_type ?? decoded.pan_entity_type;
      const pan = data.pan ?? decoded.pan;
      const bankCode = data.bank_code ?? decoded.bank_code;
      const branchCode = data.branch_code ?? decoded.branch_code;
      if (stateCode !== undefined && (typeof stateCode === "string" || stateCode === null)) mapped.state_code = stateCode;
      if (stateName !== undefined && (typeof stateName === "string" || stateName === null)) mapped.state_name = stateName;
      if (entityType !== undefined && (typeof entityType === "string" || entityType === null)) mapped.entity_type = entityType;
      if (pan !== undefined && (typeof pan === "string" || pan === null)) mapped.pan = pan;
      if (bankCode !== undefined && (typeof bankCode === "string" || bankCode === null)) mapped.bank_code = bankCode;
      if (branchCode !== undefined && (typeof branchCode === "string" || branchCode === null)) mapped.branch_code = branchCode;

      result = {
        fetched_at: toUtcIso(meta.fetched_at),
        stale: false,
        source: sourceString(meta, "structural-validator"),
        verification_level: "structural",
        data: mapped,
      };
      break;
    }
    case REGULATORY_UPDATES_TOOL_ID: {
      if (meta.stale === true || isTooOld(meta.fetched_at, REGULATORY_MAX_AGE_HOURS)) {
        return { outcome: "failed", reason_codes: ["stale_data"] };
      }
      const rawItems = Array.isArray(data.items) ? data.items : [];
      const items = rawItems.slice(0, 50).map(item => {
        const i = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        return {
          source: String(i.source ?? "").slice(0, 64),
          kind: String(i.kind ?? "").slice(0, 64),
          title: String(i.title ?? "").slice(0, 512),
          url: String(i.url ?? i.link ?? "").slice(0, 2048),
          published_at: typeof i.published_at === "string" ? i.published_at.slice(0, 64) : null,
        };
      });
      result = {
        fetched_at: toUtcIso(meta.fetched_at),
        stale: false,
        source: sourceString(meta, "rbi-sebi-feeds"),
        verification_level: "structural",
        data: {
          count: items.length,
          window_days: Math.min(90, Math.max(1, Number(data.window_days ?? 7))),
          max_age_hours: REGULATORY_MAX_AGE_HOURS,
          items,
        },
      };
      break;
    }
    case COMPLIANCE_DEADLINES_TOOL_ID: {
      const mapped: Record<string, unknown> = {
        extensions_applied: Boolean(meta.extensions_applied ?? false),
      };
      if (typeof data.month === "string") mapped.month = data.month;
      if (typeof data.count === "number") mapped.count = data.count;
      if (Array.isArray(data.deadlines)) {
        mapped.deadlines = data.deadlines.slice(0, 200).map(d => {
          const item = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
          return {
            category: String(item.category ?? "").slice(0, 64),
            title: String(item.title ?? "").slice(0, 256),
            due_date: String(item.due_date ?? item.date ?? "").slice(0, 32),
            note: typeof item.note === "string" ? item.note.slice(0, 512) : null,
          };
        });
      }
      if (!Array.isArray(data.deadlines) && Object.keys(data).length > 0) {
        mapped.fiscal_year = data;
      }
      result = {
        fetched_at: toUtcIso(meta.fetched_at),
        stale: false,
        source: sourceString(meta, "statutory-calendar"),
        verification_level: "structural",
        data: mapped,
      };
      break;
    }
    case MARKETS_RATES_TOOL_ID: {
      if (meta.stale === true || isTooOld(meta.fetched_at, MARKETS_RATES_MAX_AGE_HOURS)) {
        return { outcome: "failed", reason_codes: ["stale_data"] };
      }
      result = {
        fetched_at: toUtcIso(meta.fetched_at),
        stale: false,
        source: sourceString(meta, "rbi-policy-ecb-fx"),
        verification_level: "structural",
        data: {
          rbi_policy_rates: data.rbi_policy_rates,
          fx: data.fx ?? null,
          max_age_hours: MARKETS_RATES_MAX_AGE_HOURS,
        },
      };
      break;
    }
    case AGRI_MANDI_PRICES_TOOL_ID: {
      if (meta.stale === true || isTooOld(meta.fetched_at, AGRI_MANDI_MAX_AGE_HOURS)) {
        return { outcome: "failed", reason_codes: ["stale_data"] };
      }
      const rawRecords = Array.isArray(data.records) ? data.records : [];
      const records = rawRecords.slice(0, 50).map(r => {
        const rec = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
        return {
          state: String(rec.state ?? "").slice(0, 64),
          district: String(rec.district ?? "").slice(0, 128),
          market: String(rec.market ?? "").slice(0, 128),
          commodity: String(rec.commodity ?? "").slice(0, 128),
          variety: typeof rec.variety === "string" ? rec.variety.slice(0, 128) : null,
          grade: typeof rec.grade === "string" ? rec.grade.slice(0, 64) : null,
          arrival_date: typeof rec.arrival_date === "string" ? rec.arrival_date.slice(0, 32) : null,
          min_price: typeof rec.min_price === "number" ? rec.min_price : null,
          max_price: typeof rec.max_price === "number" ? rec.max_price : null,
          modal_price: typeof rec.modal_price === "number" ? rec.modal_price : null,
        };
      });
      result = {
        fetched_at: toUtcIso(meta.fetched_at),
        stale: false,
        source: sourceString(meta, "data.gov.in"),
        verification_level: "structural",
        data: {
          state: String(data.state ?? "").slice(0, 64),
          matched: Math.max(0, Number(data.matched ?? records.length)),
          returned: records.length,
          latest_arrival_date: typeof meta.latest_arrival_date === "string" ? meta.latest_arrival_date.slice(0, 32) : null,
          unit: String(meta.unit ?? "INR per quintal (100 kg)").slice(0, 128),
          max_age_hours: AGRI_MANDI_MAX_AGE_HOURS,
          records,
        },
      };
      break;
    }
    default:
      return { outcome: "unsupported", reason_codes: ["unsupported_tool"] };
  }

  if (!validateToolResultV1(toolId, result)) {
    return { outcome: "failed", reason_codes: ["result_not_verified"] };
  }
  return { outcome: "accepted", result };
}

export type DispatchSyncTool = (toolId: string, payload: unknown, signal: AbortSignal) => Promise<Completion>;

export function createDataWorkerDispatch(config: DataWorkerConfig): DispatchSyncTool {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const keyId = config.keyId ?? "gateway-v1";
  const timeoutMs = config.timeoutMs ?? 5000;
  const fetchFn = config.fetchImpl ?? fetch;
  if (!config.hmacSecret) throw new Error("DATA_WORKER_HMAC_SECRET is required");

  return async (toolId: string, payload: unknown, signal: AbortSignal): Promise<Completion> => {
    const pathAndQuery = buildWorkerPath(toolId, payload);
    const headers = signGatewayRequest(config.hmacSecret, "GET", pathAndQuery, Buffer.alloc(0), keyId);
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let response: Response;
    try {
      response = await fetchFn(`${baseUrl}${pathAndQuery}`, {
        method: "GET",
        headers: { Accept: "application/json", ...headers },
        signal: requestSignal,
      });
    } catch (error) {
      if ((error as { name?: string })?.name === "TimeoutError" || (error as { name?: string })?.name === "AbortError") {
        return { outcome: "timed_out", reason_codes: ["upstream_timeout"] };
      }
      return { outcome: "failed", reason_codes: ["upstream_unavailable"] };
    }

    if (response.status >= 500) {
      return { outcome: "failed", reason_codes: ["upstream_unavailable"] };
    }
    if (response.status === 401 || response.status === 403) {
      return { outcome: "failed", reason_codes: ["upstream_auth_failed"] };
    }
    if (!response.ok) {
      return { outcome: "failed", reason_codes: ["upstream_rejected"] };
    }

    let rawBytes: Buffer;
    try {
      rawBytes = Buffer.from(await response.arrayBuffer());
    } catch {
      return { outcome: "failed", reason_codes: ["upstream_unavailable"] };
    }
    if (rawBytes.length > DATA_RESULT_MAX_BYTES * 2) {
      return { outcome: "failed", reason_codes: ["result_not_verified"] };
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBytes.toString("utf8"));
    } catch {
      return { outcome: "failed", reason_codes: ["result_not_verified"] };
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { outcome: "failed", reason_codes: ["result_not_verified"] };
    }
    return normalizeResponse(toolId, body as Record<string, unknown>, payload);
  };
}
