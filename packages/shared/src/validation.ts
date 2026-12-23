import { createRequire } from "node:module";
import { Ajv } from "ajv";
import type { FormatsPlugin } from "ajv-formats";
import {
  GST_INVOICE_TOOL_ID, INVOICE_RESULT_MAX_BYTES,
  gstInvoiceInputSchemaV1, gstInvoiceResultSchemaV1,
} from "./invoice-v1.js";
import type { GstInvoiceInputV1, GstInvoiceResultV1 } from "./invoice-v1.js";
import { DATA_RESULT_MAX_BYTES } from "./data-tools-v1.js";
import { WEB_READ_TOOL_ID, restSchemasV1 } from "./rest-v1.js";
import type { RunReceiptV1 } from "./rest-v1.js";
import { TOOL_REGISTRY_V1, getToolSpec } from "./tools-v1.js";

const addFormats = createRequire(import.meta.url)("ajv-formats") as FormatsPlugin;

export function createContractAjv(): Ajv {
  return addFormats(new Ajv({ strict: true, ownProperties: true }));
}

const ajv = createContractAjv();
export const validateGstInvoiceInputV1 = ajv.compile<GstInvoiceInputV1>(gstInvoiceInputSchemaV1);
const validateInvoiceShape = ajv.compile<GstInvoiceResultV1>(gstInvoiceResultSchemaV1);
const validateReceiptShape = ajv.compile<RunReceiptV1>(restSchemasV1.receipt);

const inputValidators = new Map(
  Object.entries(TOOL_REGISTRY_V1).map(([id, spec]) => [id, ajv.compile(spec.input_schema)]),
);
const resultValidators = new Map(
  Object.entries(TOOL_REGISTRY_V1).map(([id, spec]) => [id, ajv.compile(spec.output_schema)]),
);

export function validateToolInputV1(toolId: string, value: unknown): boolean {
  const validator = inputValidators.get(toolId);
  return validator ? validator(value) : false;
}

export function validateToolResultV1(toolId: string, value: unknown): boolean {
  const spec = getToolSpec(toolId);
  if (!spec) return false;
  if (toolId === GST_INVOICE_TOOL_ID) return validateGstInvoiceResultV1(value);
  const validator = resultValidators.get(toolId);
  if (!validator || !validator(value)) return false;
  const maxBytes = spec.result_max_bytes || DATA_RESULT_MAX_BYTES;
  return Buffer.byteLength(JSON.stringify(value), "utf8") <= maxBytes;
}

/** Shape and transport bounds. The coordinator still verifies evidence and tax arithmetic. */
export function validateGstInvoiceResultV1(value: unknown): value is GstInvoiceResultV1 {
  return validateInvoiceShape(value)
    && Buffer.byteLength(JSON.stringify(value), "utf8") <= INVOICE_RESULT_MAX_BYTES
    && value.evidence.every(({ page }) => page <= value.pages);
}

export function validateRunReceiptV1(value: unknown): value is RunReceiptV1 {
  if (!validateReceiptShape(value)) return false;
  const spec = getToolSpec(value.tool_id);
  const unitPrice = spec ? spec.unit_price_paise : value.tool_id === WEB_READ_TOOL_ID ? 100 : 0;
  const maxUnits = spec ? spec.max_units : value.tool_id === WEB_READ_TOOL_ID ? 1 : 0;
  if (unitPrice <= 0 || maxUnits <= 0) return false;
  if (value.hold_paise > maxUnits * unitPrice || value.hold_paise % unitPrice !== 0) return false;
  if (value.state === "queued" || value.state === "running") return value.reserved_paise === value.hold_paise;
  if (value.charged_paise !== value.hold_paise - value.released_paise) return false;
  if (value.state !== "succeeded") return true;
  if (value.charged_paise !== unitPrice * value.billed_units) return false;
  if (value.result === null) return true;
  if (value.tool_id === GST_INVOICE_TOOL_ID) {
    return value.result.pages === value.billed_units && validateGstInvoiceResultV1(value.result);
  }
  if (value.tool_id === WEB_READ_TOOL_ID) {
    return Buffer.byteLength(value.result.markdown, "utf8") <= 32768;
  }
  return value.billed_units === 1 && validateToolResultV1(value.tool_id, value.result);
}
