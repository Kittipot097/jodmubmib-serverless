import type { ReceiptData, ReceiptItem } from "./receipt";

/**
 * Field-by-field comparison of an extraction against ground truth, producing
 * precision / recall / F1. Ported from the JodMubMib research evaluation.
 *
 * Per field:
 *   - TP: ground truth has a value and the extraction matches it
 *   - FP: extraction has a value but ground truth is null or different
 *   - FN: ground truth has a value but extraction is null or different
 *   - both null: skipped (a true negative, not counted)
 *
 * Line items are paired by name similarity first (character-bigram Dice coefficient,
 * which works for Thai text that has no spaces between words), then qty / unit_price
 * are compared within each matched pair.
 */

const NUMBER_TOLERANCE = 0.01;
const ITEM_NAME_MATCH_THRESHOLD = 0.5;

export interface FieldOutcome {
  field: string;
  truePositive: boolean;
  falsePositive: boolean;
  falseNegative: boolean;
}

export interface EvalScore {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
  fields: FieldOutcome[];
}

function normalizeString(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

function bigrams(s: string): Set<string> {
  const norm = normalizeString(s);
  const grams = new Set<string>();
  for (let i = 0; i < norm.length - 1; i++) grams.add(norm.slice(i, i + 2));
  if (grams.size === 0 && norm.length > 0) grams.add(norm);
  return grams;
}

/** Dice coefficient over character bigrams, 0..1. */
export function stringSimilarity(a: string, b: string): number {
  if (normalizeString(a) === normalizeString(b)) return 1;
  const setA = bigrams(a);
  const setB = bigrams(b);
  let overlap = 0;
  for (const gram of setA) if (setB.has(gram)) overlap++;
  return (2 * overlap) / (setA.size + setB.size);
}

const stringsMatch = (a: string, b: string): boolean => normalizeString(a) === normalizeString(b);
const numbersMatch = (a: number, b: number): boolean => Math.abs(a - b) <= NUMBER_TOLERANCE;

function scoreScalarField<T>(
  field: string,
  extracted: T | null,
  groundTruth: T | null,
  matches: (a: T, b: T) => boolean,
): FieldOutcome | null {
  if (extracted === null && groundTruth === null) return null;
  const isMatch = extracted !== null && groundTruth !== null && matches(extracted, groundTruth);
  return {
    field,
    truePositive: isMatch,
    falsePositive: extracted !== null && !isMatch,
    falseNegative: groundTruth !== null && !isMatch,
  };
}

type ItemPair =
  | { kind: "matched"; extracted: ReceiptItem; groundTruth: ReceiptItem }
  | { kind: "extra"; extracted: ReceiptItem }
  | { kind: "missed"; groundTruth: ReceiptItem };

/** Greedy pairing by highest name similarity within the same category. */
function matchItems(extracted: ReceiptItem[], groundTruth: ReceiptItem[]): ItemPair[] {
  const freeE = new Set(extracted.keys());
  const freeG = new Set(groundTruth.keys());
  const candidates: { ei: number; gi: number; score: number }[] = [];

  extracted.forEach((e, ei) => {
    groundTruth.forEach((g, gi) => {
      if (e.category !== g.category) return;
      const score = stringSimilarity(e.name, g.name);
      // Strictly greater: "ยางหน้า" vs "ยางหลัง" (front vs rear tyre) score exactly 0.5
      // and are different items.
      if (score > ITEM_NAME_MATCH_THRESHOLD) candidates.push({ ei, gi, score });
    });
  });
  candidates.sort((a, b) => b.score - a.score);

  const pairs: ItemPair[] = [];
  for (const { ei, gi } of candidates) {
    const e = extracted[ei];
    const g = groundTruth[gi];
    if (!e || !g || !freeE.has(ei) || !freeG.has(gi)) continue;
    pairs.push({ kind: "matched", extracted: e, groundTruth: g });
    freeE.delete(ei);
    freeG.delete(gi);
  }
  for (const ei of freeE) {
    const e = extracted[ei];
    if (e) pairs.push({ kind: "extra", extracted: e });
  }
  for (const gi of freeG) {
    const g = groundTruth[gi];
    if (g) pairs.push({ kind: "missed", groundTruth: g });
  }
  return pairs;
}

function scoreItems(extracted: ReceiptItem[], groundTruth: ReceiptItem[]): FieldOutcome[] {
  const outcomes: FieldOutcome[] = [];
  for (const pair of matchItems(extracted, groundTruth)) {
    switch (pair.kind) {
      case "matched": {
        const key = `item[${pair.groundTruth.name}]`;
        outcomes.push({ field: `${key}.name`, truePositive: true, falsePositive: false, falseNegative: false });
        const qty = scoreScalarField(`${key}.qty`, pair.extracted.qty, pair.groundTruth.qty, numbersMatch);
        if (qty) outcomes.push(qty);
        const price = scoreScalarField(
          `${key}.unit_price`,
          pair.extracted.unit_price,
          pair.groundTruth.unit_price,
          numbersMatch,
        );
        if (price) outcomes.push(price);
        break;
      }
      case "extra":
        outcomes.push({ field: `item[${pair.extracted.name}].name`, truePositive: false, falsePositive: true, falseNegative: false });
        break;
      case "missed":
        outcomes.push({ field: `item[${pair.groundTruth.name}].name`, truePositive: false, falsePositive: false, falseNegative: true });
        break;
    }
  }
  return outcomes;
}

export function scoreExtraction(extracted: ReceiptData, groundTruth: ReceiptData): EvalScore {
  const header = [
    scoreScalarField("service_date", extracted.service_date, groundTruth.service_date, stringsMatch),
    scoreScalarField("garage_name", extracted.garage_name, groundTruth.garage_name, stringsMatch),
    scoreScalarField("mileage", extracted.mileage, groundTruth.mileage, numbersMatch),
    scoreScalarField("total_amount", extracted.total_amount, groundTruth.total_amount, numbersMatch),
  ].filter((o): o is FieldOutcome => o !== null);

  const fields = [...header, ...scoreItems(extracted.items, groundTruth.items)];

  const truePositives = fields.filter((f) => f.truePositive).length;
  const falsePositives = fields.filter((f) => f.falsePositive).length;
  const falseNegatives = fields.filter((f) => f.falseNegative).length;

  const precision = truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives);
  const recall = truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  return { truePositives, falsePositives, falseNegatives, precision, recall, f1, fields };
}
