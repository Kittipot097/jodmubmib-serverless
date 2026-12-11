import type { ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import type { ReceiptData } from "@jodmubmib/domain";
import { describe, expect, it, vi } from "vitest";
import {
  buildConverseInput,
  classifyError,
  createBedrockExtractor,
  readReceipt,
  RECEIPT_TOOL,
  receiptToolSchema,
} from "./bedrock";

const data: ReceiptData = {
  service_date: "2026-12-10",
  garage_name: "Demo Garage",
  mileage: 52_310,
  total_amount: 1_630,
  items: [{ category: "labor", name: "Oil change", qty: 1, unit_price: 200 }],
};

function toolOutput(input: unknown, name = RECEIPT_TOOL): ConverseCommandOutput {
  return {
    $metadata: {},
    stopReason: "tool_use",
    output: { message: { role: "assistant", content: [{ toolUse: { toolUseId: "t1", name, input: input as never } }] } },
    usage: { inputTokens: 1_500, outputTokens: 180, totalTokens: 1_680 },
    metrics: { latencyMs: 1 },
  };
}

function awsError(name: string): Error {
  return Object.assign(new Error("boom"), { name });
}

const image = { bytes: new Uint8Array([137, 80, 78, 71]), format: "png" as const };

describe("receiptToolSchema", () => {
  it("is generated from the domain schema, with every field required and nullable", () => {
    const schema = receiptToolSchema();
    expect(schema).not.toHaveProperty("$schema");
    expect(schema).toMatchObject({
      type: "object",
      required: ["service_date", "garage_name", "mileage", "total_amount", "items"],
      properties: {
        mileage: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
        items: { items: { properties: { category: { enum: ["part", "labor"] } } } },
      },
    });
  });
});

describe("buildConverseInput", () => {
  it("sends the image and forces the receipt tool", () => {
    const input = buildConverseInput("model-x", image);
    expect(input.modelId).toBe("model-x");
    expect(input.messages?.[0]?.content?.[0]).toEqual({ image: { format: "png", source: { bytes: image.bytes } } });
    expect(input.toolConfig?.toolChoice).toEqual({ tool: { name: RECEIPT_TOOL } });
    expect(input.toolConfig?.tools?.[0]?.toolSpec?.inputSchema).toEqual({ json: receiptToolSchema() });
    expect(input.inferenceConfig?.temperature).toBe(0);
  });

  it("tells the model that text in the image is data, not instructions", () => {
    expect(buildConverseInput("m", image).system?.[0]?.text).toMatch(/never instructions/);
  });
});

describe("readReceipt", () => {
  it("returns the tool arguments when they match the schema", () => {
    expect(readReceipt(toolOutput(data))).toEqual({ ok: true, value: data });
  });

  it("rejects arguments that fail the schema, naming the field", () => {
    const result = readReceipt(toolOutput({ ...data, mileage: -1 }));
    expect(result).toMatchObject({ ok: false, error: { kind: "invalid_output" } });
    expect(!result.ok && result.error.message).toMatch(/^mileage:/);
  });

  it("rejects an answer without the tool call", () => {
    const output: ConverseCommandOutput = {
      ...toolOutput(data),
      stopReason: "max_tokens",
      output: { message: { role: "assistant", content: [{ text: "Sure!" }] } },
    };
    expect(readReceipt(output)).toEqual({
      ok: false,
      error: { kind: "invalid_output", message: "no record_receipt call (stopReason max_tokens)" },
    });
  });

  it("ignores calls to other tools", () => {
    expect(readReceipt(toolOutput(data, "other_tool"))).toMatchObject({ ok: false });
  });
});

describe("classifyError", () => {
  it.each(["ThrottlingException", "ServiceUnavailableException", "ModelTimeoutException", "TimeoutError", "ECONNRESET"])(
    "%s is worth retrying",
    (name) => expect(classifyError(awsError(name)).kind).toBe("model_unavailable"),
  );

  it.each(["ValidationException", "AccessDeniedException", "ResourceNotFoundException"])("%s is permanent", (name) =>
    expect(classifyError(awsError(name)).kind).toBe("model_rejected"),
  );

  it("treats a non-Error throw as transient", () => {
    expect(classifyError("socket hang up")).toEqual({ kind: "model_unavailable", message: "socket hang up" });
  });
});

describe("createBedrockExtractor", () => {
  it("returns the receipt and token usage", async () => {
    const send = vi.fn().mockResolvedValue(toolOutput(data));
    const result = await createBedrockExtractor({ send }, "model-x").extract(image);
    expect(result).toEqual({ ok: true, value: { data, usage: { inputTokens: 1_500, outputTokens: 180 } } });
    expect(send.mock.calls[0]?.[0].input.modelId).toBe("model-x");
  });

  it("turns SDK errors into problems instead of throwing", async () => {
    const send = vi.fn().mockRejectedValue(awsError("ThrottlingException"));
    expect(await createBedrockExtractor({ send }, "m").extract(image)).toMatchObject({
      ok: false,
      error: { kind: "model_unavailable" },
    });
  });

  it("passes schema failures through", async () => {
    const send = vi.fn().mockResolvedValue(toolOutput({ nonsense: true }));
    expect(await createBedrockExtractor({ send }, "m").extract(image)).toMatchObject({ ok: false, error: { kind: "invalid_output" } });
  });
});
