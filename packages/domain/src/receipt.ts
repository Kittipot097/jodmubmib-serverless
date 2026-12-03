import { z } from "zod";
import { err, ok, type Result } from "./result";

/**
 * Data extracted from a Thai car-repair receipt.
 * Ported from the JodMubMib (autolog-ai) app, where it is the contract between the
 * vision model and the rest of the system.
 *
 * Every field is nullable on purpose: the model must return `null` instead of guessing,
 * which keeps precision/recall measurements honest (see ./scoring.ts).
 */
export const ReceiptItemSchema = z.object({
  category: z.enum(["part", "labor"]).describe("part = spare part, labor = workshop labour"),
  name: z.string().min(1).describe("Line item name as printed, e.g. engine oil"),
  qty: z.number().positive().nullable().describe("Quantity, null if not printed"),
  unit_price: z.number().nonnegative().nullable().describe("Unit price in THB, null if not printed"),
});

export const ReceiptDataSchema = z.object({
  service_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD")
    .nullable()
    .describe("Date on the receipt as YYYY-MM-DD (convert Buddhist Era to CE). null if absent"),
  garage_name: z.string().min(1).nullable().describe("Garage or service centre name. null if absent"),
  mileage: z.number().int().nonnegative().nullable().describe("Odometer reading in km. null if absent"),
  total_amount: z.number().nonnegative().nullable().describe("Net total in THB. null if absent"),
  items: z.array(ReceiptItemSchema).describe("All maintenance line items"),
});

export type ReceiptItem = z.infer<typeof ReceiptItemSchema>;
export type ReceiptData = z.infer<typeof ReceiptDataSchema>;

export type ReceiptParseError = {
  kind: "invalid_receipt";
  issues: { path: string; message: string }[];
};

/** Parse untrusted model output. Never throws; callers branch on `ok`. */
export function parseReceipt(input: unknown): Result<ReceiptData, ReceiptParseError> {
  const parsed = ReceiptDataSchema.safeParse(input);
  if (parsed.success) return ok(parsed.data);
  return err({
    kind: "invalid_receipt",
    issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  });
}
