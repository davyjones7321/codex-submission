import {
  GST_INVOICE_MAX_PAGES, GST_INVOICE_PAGE_PRICE_PAISE, GST_INVOICE_TOOL_ID, GST_INVOICE_VERSION,
  INVOICE_RESULT_MAX_BYTES, gstInvoiceInputSchemaV1, gstInvoiceResultSchemaV1,
} from "./invoice-v1.js";
import {
  AGRI_MANDI_MAX_AGE_HOURS, AGRI_MANDI_PRICES_PRICE_PAISE, AGRI_MANDI_PRICES_TOOL_ID,
  COMPLIANCE_DEADLINES_PRICE_PAISE, COMPLIANCE_DEADLINES_TOOL_ID, DATA_RESULT_MAX_BYTES,
  DATA_TOOL_DEADLINE_SECONDS, DATA_TOOL_VERSION, IDENTITY_VALIDATE_PRICE_PAISE, IDENTITY_VALIDATE_TOOL_ID,
  MARKETS_RATES_MAX_AGE_HOURS, MARKETS_RATES_PRICE_PAISE, MARKETS_RATES_TOOL_ID, REGULATORY_MAX_AGE_HOURS,
  REGULATORY_UPDATES_PRICE_PAISE, REGULATORY_UPDATES_TOOL_ID,
  agriMandiPricesInputSchemaV1, agriMandiPricesResultSchemaV1,
  complianceDeadlinesInputSchemaV1, complianceDeadlinesResultSchemaV1,
  identityValidateInputSchemaV1, identityValidateResultSchemaV1,
  marketsRatesInputSchemaV1, marketsRatesResultSchemaV1,
  regulatoryUpdatesInputSchemaV1, regulatoryUpdatesResultSchemaV1,
} from "./data-tools-v1.js";

export type ExecutionMode = "async_upload" | "sync_http";

export interface ToolRegistryEntry {
  tool_id: string;
  version: 1;
  unit: string;
  unit_price_paise: number;
  max_units: number;
  execution: ExecutionMode;
  result_max_bytes: number;
  deadline_seconds: number;
  max_age_hours?: number;
  default_enabled: boolean;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
}

export const TOOL_REGISTRY_V1 = {
  [GST_INVOICE_TOOL_ID]: {
    tool_id: GST_INVOICE_TOOL_ID,
    version: GST_INVOICE_VERSION,
    unit: "physical_page",
    unit_price_paise: GST_INVOICE_PAGE_PRICE_PAISE,
    max_units: GST_INVOICE_MAX_PAGES,
    execution: "async_upload",
    result_max_bytes: INVOICE_RESULT_MAX_BYTES,
    deadline_seconds: 120,
    default_enabled: true,
    input_schema: gstInvoiceInputSchemaV1,
    output_schema: gstInvoiceResultSchemaV1,
  },
  [IDENTITY_VALIDATE_TOOL_ID]: {
    tool_id: IDENTITY_VALIDATE_TOOL_ID,
    version: DATA_TOOL_VERSION,
    unit: "call",
    unit_price_paise: IDENTITY_VALIDATE_PRICE_PAISE,
    max_units: 1,
    execution: "sync_http",
    result_max_bytes: DATA_RESULT_MAX_BYTES,
    deadline_seconds: DATA_TOOL_DEADLINE_SECONDS,
    default_enabled: true,
    input_schema: identityValidateInputSchemaV1,
    output_schema: identityValidateResultSchemaV1,
  },
  [REGULATORY_UPDATES_TOOL_ID]: {
    tool_id: REGULATORY_UPDATES_TOOL_ID,
    version: DATA_TOOL_VERSION,
    unit: "call",
    unit_price_paise: REGULATORY_UPDATES_PRICE_PAISE,
    max_units: 1,
    execution: "sync_http",
    result_max_bytes: DATA_RESULT_MAX_BYTES,
    deadline_seconds: DATA_TOOL_DEADLINE_SECONDS,
    max_age_hours: REGULATORY_MAX_AGE_HOURS,
    default_enabled: true,
    input_schema: regulatoryUpdatesInputSchemaV1,
    output_schema: regulatoryUpdatesResultSchemaV1,
  },
  [COMPLIANCE_DEADLINES_TOOL_ID]: {
    tool_id: COMPLIANCE_DEADLINES_TOOL_ID,
    version: DATA_TOOL_VERSION,
    unit: "call",
    unit_price_paise: COMPLIANCE_DEADLINES_PRICE_PAISE,
    max_units: 1,
    execution: "sync_http",
    result_max_bytes: DATA_RESULT_MAX_BYTES,
    deadline_seconds: DATA_TOOL_DEADLINE_SECONDS,
    default_enabled: true,
    input_schema: complianceDeadlinesInputSchemaV1,
    output_schema: complianceDeadlinesResultSchemaV1,
  },
  [MARKETS_RATES_TOOL_ID]: {
    tool_id: MARKETS_RATES_TOOL_ID,
    version: DATA_TOOL_VERSION,
    unit: "call",
    unit_price_paise: MARKETS_RATES_PRICE_PAISE,
    max_units: 1,
    execution: "sync_http",
    result_max_bytes: DATA_RESULT_MAX_BYTES,
    deadline_seconds: DATA_TOOL_DEADLINE_SECONDS,
    max_age_hours: MARKETS_RATES_MAX_AGE_HOURS,
    default_enabled: false,
    input_schema: marketsRatesInputSchemaV1,
    output_schema: marketsRatesResultSchemaV1,
  },
  [AGRI_MANDI_PRICES_TOOL_ID]: {
    tool_id: AGRI_MANDI_PRICES_TOOL_ID,
    version: DATA_TOOL_VERSION,
    unit: "call",
    unit_price_paise: AGRI_MANDI_PRICES_PRICE_PAISE,
    max_units: 1,
    execution: "sync_http",
    result_max_bytes: DATA_RESULT_MAX_BYTES,
    deadline_seconds: DATA_TOOL_DEADLINE_SECONDS,
    max_age_hours: AGRI_MANDI_MAX_AGE_HOURS,
    default_enabled: false,
    input_schema: agriMandiPricesInputSchemaV1,
    output_schema: agriMandiPricesResultSchemaV1,
  },
} as const satisfies Record<string, ToolRegistryEntry>;

export const REGISTRY_TOOL_IDS_V1 = Object.keys(TOOL_REGISTRY_V1) as (keyof typeof TOOL_REGISTRY_V1)[];

export function getToolSpec(toolId: string): ToolRegistryEntry | undefined {
  if (Object.hasOwn(TOOL_REGISTRY_V1, toolId)) {
    return TOOL_REGISTRY_V1[toolId as keyof typeof TOOL_REGISTRY_V1];
  }
  return undefined;
}
