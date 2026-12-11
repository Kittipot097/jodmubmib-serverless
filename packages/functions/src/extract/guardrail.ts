import {
  ApplyGuardrailCommand,
  type ApplyGuardrailCommandInput,
  type ApplyGuardrailCommandOutput,
  type BedrockRuntimeClient,
} from "@aws-sdk/client-bedrock-runtime";
import { err, ok, type ReceiptData } from "@jodmubmib/domain";
import { classifyError } from "./bedrock";
import type { ContentGuard } from "./process";

export type GuardrailRef = { id: string; version: string };

/** Text the Guardrail found and asked to mask, with the label that replaces it. */
export type Match = { text: string; label: string };

/** The free-text fields of a receipt: the only places personal data could be copied to. */
export function freeText(data: ReceiptData): string[] {
  return [data.garage_name, ...data.items.map((i) => i.name)].filter((t): t is string => t !== null && t.length > 0);
}

/**
 * Replace every match with `{LABEL}` in the free-text fields. Longest first, so overlaps mask
 * fully; among equal matches the first one listed wins.
 */
export function maskMatches(data: ReceiptData, matches: Match[]): ReceiptData {
  const ordered = [...matches].filter((m) => m.text.length > 0).sort((a, b) => b.text.length - a.text.length);
  const mask = (text: string) => ordered.reduce((t, m) => t.split(m.text).join(`{${m.label}}`), text);
  return {
    ...data,
    garage_name: data.garage_name === null ? null : mask(data.garage_name),
    items: data.items.map((item) => ({ ...item, name: mask(item.name) })),
  };
}

/** What the sensitive-information policy asked to mask, and whether anything asked to block. */
export function readAssessments(output: ApplyGuardrailCommandOutput): { matches: Match[]; blocked: string[] } {
  const matches: Match[] = [];
  const blocked: string[] = [];
  for (const assessment of output.assessments ?? []) {
    const sensitive = assessment.sensitiveInformationPolicy;
    // Regexes first: when a Thai-specific pattern and a generic detector flag the same text (the
    // built-in PHONE detector also flags national IDs), the specific label wins in maskMatches.
    for (const regex of sensitive?.regexes ?? []) {
      if (regex.action === "ANONYMIZED" && regex.match) matches.push({ text: regex.match, label: regex.name ?? "PII" });
      if (regex.action === "BLOCKED") blocked.push(regex.name ?? "PII");
    }
    for (const pii of sensitive?.piiEntities ?? []) {
      if (pii.action === "ANONYMIZED" && pii.match) matches.push({ text: pii.match, label: pii.type ?? "PII" });
      if (pii.action === "BLOCKED") blocked.push(pii.type ?? "PII");
    }
    for (const filter of assessment.contentPolicy?.filters ?? []) {
      if (filter.action === "BLOCKED") blocked.push(filter.type ?? "CONTENT");
    }
  }
  return { matches, blocked };
}

/**
 * ContentGuard backed by the ApplyGuardrail API, called separately from the model: a Guardrail
 * attached to Converse does not evaluate tool-use arguments, which is where the receipt is
 * (ADR 0006).
 */
export function createBedrockGuard(client: Pick<BedrockRuntimeClient, "send">, guardrail: GuardrailRef): ContentGuard {
  const apply = async (input: Pick<ApplyGuardrailCommandInput, "source" | "content">) =>
    client.send(new ApplyGuardrailCommand({ guardrailIdentifier: guardrail.id, guardrailVersion: guardrail.version, ...input }));

  return {
    async screenImage(image) {
      let output;
      try {
        output = await apply({ source: "INPUT", content: [{ image: { format: image.format, source: { bytes: image.bytes } } }] });
      } catch (error) {
        return err(classifyError(error));
      }
      if (output.action !== "GUARDRAIL_INTERVENED") return ok(undefined);
      const { blocked } = readAssessments(output);
      return err({ kind: "blocked", message: blocked.length > 0 ? blocked.join(", ") : (output.actionReason ?? "image refused") });
    },

    async redact(data) {
      const texts = freeText(data);
      if (texts.length === 0) return ok({ data, masked: [] });
      let output;
      try {
        output = await apply({ source: "OUTPUT", content: [{ text: { text: texts.join("\n") } }] });
      } catch (error) {
        return err(classifyError(error));
      }
      if (output.action !== "GUARDRAIL_INTERVENED") return ok({ data, masked: [] });
      const { matches, blocked } = readAssessments(output);
      if (blocked.length > 0) return err({ kind: "blocked", message: blocked.join(", ") });
      return ok({ data: maskMatches(data, matches), masked: [...new Set(matches.map((m) => m.label))].sort() });
    },
  };
}
