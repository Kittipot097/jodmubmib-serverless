import { createHash } from "node:crypto";
import * as bedrock from "aws-cdk-lib/aws-bedrock";
import { Construct } from "constructs";

/**
 * Thai formats are matched with regexes: the built-in PII detectors are tuned for English and
 * other Latin-script formats. Bedrock runs these patterns; the names become the mask labels.
 */
export const THAI_REGEXES = [
  {
    name: "THAI_PHONE",
    description: "Thai landline or mobile number, e.g. 02-123-4567 or 081-234-5678",
    pattern: "0[2-9][0-9]?[- ]?[0-9]{3}[- ]?[0-9]{4}",
  },
  {
    name: "THAI_NATIONAL_ID",
    description: "13-digit Thai national ID (same shape as a tax ID), e.g. 1-2345-67890-12-3",
    pattern: "[0-9][- ]?[0-9]{4}[- ]?[0-9]{5}[- ]?[0-9]{2}[- ]?[0-9]",
  },
];

/**
 * Policies of the receipt Guardrail (ADR 0006). It is applied with the ApplyGuardrail API, in two
 * calls per receipt:
 *
 * - INPUT, the image: content filters refuse sexual, violent, hateful or insulting images before
 *   the model sees them. In ap-southeast-1 image filtering is in preview and covers these four
 *   categories only.
 * - OUTPUT, the extracted free text: personal data the model copied (phone numbers, e-mail
 *   addresses, card numbers, national IDs) is masked before the result is stored.
 */
const CONFIG = {
  name: "jodmubmib-receipts",
  description: "Screens receipt images and masks personal data in extracted text",
  blockedInputMessaging: "This image cannot be processed.",
  blockedOutputsMessaging: "This content cannot be stored.",
  contentPolicyConfig: {
    // MEDIUM: a refused receipt costs the user more than an unusual photo slipping through.
    filtersConfig: ["SEXUAL", "VIOLENCE", "HATE", "INSULTS"].map((type) => ({
      type,
      inputStrength: "MEDIUM",
      inputModalities: ["IMAGE"],
      // The OUTPUT call carries receipt text only; it is checked for personal data, not content.
      outputStrength: "NONE",
    })),
  },
  sensitiveInformationPolicyConfig: {
    piiEntitiesConfig: ["EMAIL", "PHONE", "CREDIT_DEBIT_CARD_NUMBER"].map((type) => ({ type, action: "ANONYMIZE" })),
    regexesConfig: THAI_REGEXES.map((r) => ({ ...r, action: "ANONYMIZE" })),
  },
} satisfies bedrock.CfnGuardrailProps;

export class ReceiptGuardrail extends Construct {
  readonly guardrailId: string;
  readonly guardrailArn: string;
  /** The published version the Lambda pins, never the mutable DRAFT. */
  readonly version: string;

  constructor(scope: Construct, id: string) {
    super(scope, id);
    const guardrail = new bedrock.CfnGuardrail(this, "Guardrail", CONFIG);
    // Versions are immutable. Naming the version after a hash of the policies publishes a new one
    // whenever they change, and CloudFormation then removes the old one.
    const hash = createHash("sha256").update(JSON.stringify(CONFIG)).digest("hex").slice(0, 8);
    const version = new bedrock.CfnGuardrailVersion(this, `Version${hash}`, {
      guardrailIdentifier: guardrail.attrGuardrailId,
      description: `policies ${hash}`,
    });
    this.guardrailId = guardrail.attrGuardrailId;
    this.guardrailArn = guardrail.attrGuardrailArn;
    this.version = version.attrVersion;
  }
}
