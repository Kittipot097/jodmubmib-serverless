// The Bedrock model used for extraction. Shared by the Lambda (via an environment variable set
// in CDK), the IAM policy that allows invoking exactly this model, and the eval script.
//
// Claude Haiku 4.5 through the global cross-Region inference profile. Newer Claude models are
// listed in the Region but not enabled for this account; Haiku 4.5 reads images, supports
// forced tool use and keeps the per-receipt cost to a fraction of a cent (ADR 0004).

export const EXTRACTION_FOUNDATION_MODEL = "anthropic.claude-haiku-4-5-20251001-v1:0";

/** Inference profile id passed to Converse. */
export const EXTRACTION_MODEL_ID = `global.${EXTRACTION_FOUNDATION_MODEL}`;
