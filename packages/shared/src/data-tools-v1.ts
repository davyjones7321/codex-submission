import { boundedString, closedObject, literal, nullable, timestampSchema, versioned } from "./schema.js";

export const IDENTITY_VALIDATE_TOOL_ID = "in.identity.validate";
export const REGULATORY_UPDATES_TOOL_ID = "in.regulatory.updates";
export const COMPLIANCE_DEADLINES_TOOL_ID = "in.compliance.deadlines";
export const MARKETS_RATES_TOOL_ID = "in.markets.rates";
export const AGRI_MANDI_PRICES_TOOL_ID = "in.agri.mandi_prices";

export const DATA_TOOL_IDS_V1 = [
  IDENTITY_VALIDATE_TOOL_ID,
  REGULATORY_UPDATES_TOOL_ID,
  COMPLIANCE_DEADLINES_TOOL_ID,
  MARKETS_RATES_TOOL_ID,
  AGRI_MANDI_PRICES_TOOL_ID,
] as const;

export type DataToolIdV1 = (typeof DATA_TOOL_IDS_V1)[number];
export const DATA_TOOL_VERSION = 1;
export const DATA_RESULT_MAX_BYTES = 64 * 1024;
export const DATA_TOOL_DEADLINE_SECONDS = 30;

export const IDENTITY_VALIDATE_PRICE_PAISE = 10;
export const REGULATORY_UPDATES_PRICE_PAISE = 50;
export const COMPLIANCE_DEADLINES_PRICE_PAISE = 25;
export const MARKETS_RATES_PRICE_PAISE = 10;
export const AGRI_MANDI_PRICES_PRICE_PAISE = 25;

export const REGULATORY_MAX_AGE_HOURS = 9;
export const MARKETS_RATES_MAX_AGE_HOURS = 9;
export const AGRI_MANDI_MAX_AGE_HOURS = 36;

export type VerificationLevel = "structural" | "registry";

export interface DataResultEnvelope<Data> {
  fetched_at: string;
  stale: false;
  source: string;
  verification_level: VerificationLevel;
  data: Data;
}

export interface IdentityValidateInputV1 {
  kind: "gstin" | "pan" | "ifsc";
  value: string;
}

export interface IdentityValidateDataV1 {
  kind: "gstin" | "pan" | "ifsc";
  value: string;
  valid: boolean;
  reason?: string;
  checks: Record<string, boolean | string | null>;
  state_code?: string | null;
  state_name?: string | null;
  entity_type?: string | null;
  pan?: string | null;
  bank_code?: string | null;
  branch_code?: string | null;
  note: string;
}

export interface RegulatoryUpdatesInputV1 {
  source?: string;
  kind?: string;
  q?: string;
  days?: number;
  limit?: number;
}

export interface RegulatoryUpdateItemV1 {
  source: string;
  kind: string;
  title: string;
  url: string;
  published_at: string | null;
}

export interface RegulatoryUpdatesDataV1 {
  count: number;
  window_days: number;
  max_age_hours: number;
  items: RegulatoryUpdateItemV1[];
}

export interface ComplianceDeadlinesInputV1 {
  month?: string;
  category?: string;
  date?: string;
}

export interface ComplianceDeadlineItemV1 {
  category: string;
  title: string;
  due_date: string;
  note?: string | null;
}

export interface ComplianceDeadlinesDataV1 {
  month?: string;
  count?: number;
  deadlines?: ComplianceDeadlineItemV1[];
  fiscal_year?: Record<string, unknown>;
  extensions_applied: boolean;
}

export type MarketsRatesInputV1 = Record<string, never>;

export interface MarketsRatesDataV1 {
  rbi_policy_rates: {
    as_of: string;
    source_url: string;
    rates: Record<string, number | string | null>;
  };
  fx: {
    base: string;
    date: string;
    rates: Record<string, number>;
  } | null;
  max_age_hours: number;
}

export interface AgriMandiPricesInputV1 {
  state: string;
  commodity?: string;
  district?: string;
  market?: string;
  limit?: number;
}

export interface AgriMandiRecordV1 {
  state: string;
  district: string;
  market: string;
  commodity: string;
  variety: string | null;
  grade: string | null;
  arrival_date: string | null;
  min_price: number | null;
  max_price: number | null;
  modal_price: number | null;
}

export interface AgriMandiPricesDataV1 {
  state: string;
  matched: number;
  returned: number;
  latest_arrival_date: string | null;
  unit: string;
  max_age_hours: number;
  records: AgriMandiRecordV1[];
}

export type IdentityValidateResultV1 = DataResultEnvelope<IdentityValidateDataV1> & { verification_level: "structural" };
export type RegulatoryUpdatesResultV1 = DataResultEnvelope<RegulatoryUpdatesDataV1>;
export type ComplianceDeadlinesResultV1 = DataResultEnvelope<ComplianceDeadlinesDataV1> & { verification_level: "structural" };
export type MarketsRatesResultV1 = DataResultEnvelope<MarketsRatesDataV1>;
export type AgriMandiPricesResultV1 = DataResultEnvelope<AgriMandiPricesDataV1>;

const utcTimestamp = { ...timestampSchema, pattern: "Z$" } as const;
const nullableStr = (max: number) => nullable({ type: "string", maxLength: max });
const nullableNum = nullable({ type: "number" });

function envelopeShape<Data extends object>(data: Data, verificationLevel: object = { enum: ["structural", "registry"] }) {
  return closedObject({
    fetched_at: utcTimestamp,
    stale: literal(false),
    source: boundedString(512),
    verification_level: verificationLevel,
    data,
  });
}

// --- Input shapes (closed, strictly bounded) ---
export const identityValidateInputShape = closedObject({
  kind: { enum: ["gstin", "pan", "ifsc"] },
  value: boundedString(40),
});

export const regulatoryUpdatesInputShape = closedObject({
  source: boundedString(32),
  kind: boundedString(32),
  q: boundedString(256),
  days: { type: "integer", minimum: 1, maximum: 90 },
  limit: { type: "integer", minimum: 1, maximum: 50 },
}, []);

export const complianceDeadlinesInputShape = closedObject({
  month: { type: "string", pattern: "^[0-9]{4}-(?:0[1-9]|1[0-2])$" },
  category: boundedString(64),
  date: { type: "string", pattern: "^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])$" },
}, []);

export const marketsRatesInputShape = closedObject({});

export const agriMandiPricesInputShape = closedObject({
  state: boundedString(64),
  commodity: boundedString(64),
  district: boundedString(64),
  market: boundedString(64),
  limit: { type: "integer", minimum: 1, maximum: 50 },
}, ["state"]);

// --- Output shapes (closed, every chargeable result carries fetched_at, stale: false, source, verification_level) ---
export const identityValidateResultShape = envelopeShape(
  closedObject({
    kind: { enum: ["gstin", "pan", "ifsc"] },
    value: boundedString(40),
    valid: { type: "boolean" },
    reason: boundedString(256),
    checks: { type: "object", maxProperties: 20, additionalProperties: { anyOf: [{ type: "boolean" }, { type: "string", maxLength: 128 }, { type: "null" }] } },
    state_code: nullableStr(8),
    state_name: nullableStr(64),
    entity_type: nullableStr(64),
    pan: nullableStr(16),
    bank_code: nullableStr(16),
    branch_code: nullableStr(16),
    note: boundedString(512),
  }, ["kind", "value", "valid", "checks", "note"]),
  literal("structural"),
);

export const regulatoryUpdatesResultShape = envelopeShape(
  closedObject({
    count: { type: "integer", minimum: 0, maximum: 50 },
    window_days: { type: "integer", minimum: 1, maximum: 90 },
    max_age_hours: { type: "integer", minimum: 1, maximum: 24 },
    items: {
      type: "array",
      maxItems: 50,
      items: closedObject({
        source: boundedString(64),
        kind: boundedString(64),
        title: boundedString(512),
        url: { type: "string", format: "uri", maxLength: 2048 },
        published_at: nullableStr(64),
      }),
    },
  }),
);

export const complianceDeadlinesResultShape = envelopeShape(
  closedObject({
    month: { type: "string", pattern: "^[0-9]{4}-(?:0[1-9]|1[0-2])$" },
    count: { type: "integer", minimum: 0, maximum: 200 },
    deadlines: {
      type: "array",
      maxItems: 200,
      items: closedObject({
        category: boundedString(64),
        title: boundedString(256),
        due_date: boundedString(32),
        note: nullableStr(512),
      }, ["category", "title", "due_date"]),
    },
    fiscal_year: { type: "object", maxProperties: 32 },
    extensions_applied: { type: "boolean" },
  }, ["extensions_applied"]),
  literal("structural"),
);

export const marketsRatesResultShape = envelopeShape(
  closedObject({
    rbi_policy_rates: closedObject({
      as_of: boundedString(32),
      source_url: { type: "string", format: "uri", maxLength: 512 },
      rates: { type: "object", maxProperties: 32, additionalProperties: { anyOf: [{ type: "number" }, { type: "string", maxLength: 64 }, { type: "null" }] } },
    }),
    fx: nullable(closedObject({
      base: boundedString(8),
      date: boundedString(32),
      rates: { type: "object", maxProperties: 64, additionalProperties: { type: "number" } },
    })),
    max_age_hours: { type: "integer", minimum: 1, maximum: 24 },
  }),
);

export const agriMandiPricesResultShape = envelopeShape(
  closedObject({
    state: boundedString(64),
    matched: { type: "integer", minimum: 0, maximum: 100000 },
    returned: { type: "integer", minimum: 0, maximum: 50 },
    latest_arrival_date: nullableStr(32),
    unit: boundedString(128),
    max_age_hours: { type: "integer", minimum: 1, maximum: 72 },
    records: {
      type: "array",
      maxItems: 50,
      items: closedObject({
        state: boundedString(64),
        district: boundedString(128),
        market: boundedString(128),
        commodity: boundedString(128),
        variety: nullableStr(128),
        grade: nullableStr(64),
        arrival_date: nullableStr(32),
        min_price: nullableNum,
        max_price: nullableNum,
        modal_price: nullableNum,
      }),
    },
  }),
);

export const identityValidateInputSchemaV1 = versioned("identity-validate-input", identityValidateInputShape);
export const identityValidateResultSchemaV1 = versioned("identity-validate-result", identityValidateResultShape);
export const regulatoryUpdatesInputSchemaV1 = versioned("regulatory-updates-input", regulatoryUpdatesInputShape);
export const regulatoryUpdatesResultSchemaV1 = versioned("regulatory-updates-result", regulatoryUpdatesResultShape);
export const complianceDeadlinesInputSchemaV1 = versioned("compliance-deadlines-input", complianceDeadlinesInputShape);
export const complianceDeadlinesResultSchemaV1 = versioned("compliance-deadlines-result", complianceDeadlinesResultShape);
export const marketsRatesInputSchemaV1 = versioned("markets-rates-input", marketsRatesInputShape);
export const marketsRatesResultSchemaV1 = versioned("markets-rates-result", marketsRatesResultShape);
export const agriMandiPricesInputSchemaV1 = versioned("agri-mandi-prices-input", agriMandiPricesInputShape);
export const agriMandiPricesResultSchemaV1 = versioned("agri-mandi-prices-result", agriMandiPricesResultShape);
