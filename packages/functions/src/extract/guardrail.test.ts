import { ApplyGuardrailCommand, type ApplyGuardrailCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import type { ReceiptData } from "@jodmubmib/domain";
import { describe, expect, it, vi } from "vitest";
import { createBedrockGuard, freeText, maskMatches, readAssessments } from "./guardrail";

const data: ReceiptData = {
  service_date: "2026-12-10",
  garage_name: "อู่ช่างเอก โทร 081-234-5678",
  mileage: 52_310,
  total_amount: 1_630,
  items: [
    { category: "part", name: "น้ำมันเครื่อง", qty: 1, unit_price: 1_250 },
    { category: "labor", name: "ค่าแรง (ลูกค้า 1-2345-67890-12-3)", qty: null, unit_price: 380 },
  ],
};

const ref = { id: "gr-123", version: "1" };
const output = (o: Partial<ApplyGuardrailCommandOutput>) => ({ action: "NONE", outputs: [], assessments: [], ...o }) as ApplyGuardrailCommandOutput;

function guardWith(...responses: (ApplyGuardrailCommandOutput | Error)[]) {
  const send = vi.fn();
  for (const r of responses) {
    if (r instanceof Error) send.mockRejectedValueOnce(r);
    else send.mockResolvedValueOnce(r);
  }
  return { guard: createBedrockGuard({ send }, ref), send };
}

const throttled = Object.assign(new Error("slow down"), { name: "ThrottlingException" });

describe("freeText", () => {
  it("collects the garage name and item names, skipping nulls", () => {
    expect(freeText({ ...data, garage_name: null })).toEqual(["น้ำมันเครื่อง", "ค่าแรง (ลูกค้า 1-2345-67890-12-3)"]);
  });
});

describe("maskMatches", () => {
  it("masks every occurrence in every free-text field and leaves numbers alone", () => {
    const masked = maskMatches(data, [
      { text: "081-234-5678", label: "THAI_PHONE" },
      { text: "1-2345-67890-12-3", label: "THAI_NATIONAL_ID" },
    ]);
    expect(masked).toEqual({
      ...data,
      garage_name: "อู่ช่างเอก โทร {THAI_PHONE}",
      items: [data.items[0], { ...data.items[1], name: "ค่าแรง (ลูกค้า {THAI_NATIONAL_ID})" }],
    });
  });

  it("masks the longest match first, so overlapping detections mask the whole value", () => {
    const masked = maskMatches({ ...data, garage_name: "โทร 081-234-5678" }, [
      { text: "234-5678", label: "PHONE" },
      { text: "081-234-5678", label: "THAI_PHONE" },
      { text: "", label: "EMPTY" },
    ]);
    expect(masked.garage_name).toBe("โทร {THAI_PHONE}");
  });
});

describe("readAssessments", () => {
  it("reads masks from PII entities and regexes, and blocks from any policy", () => {
    const result = readAssessments(
      output({
        assessments: [
          {
            sensitiveInformationPolicy: {
              piiEntities: [
                { type: "EMAIL", match: "a@b.co", action: "ANONYMIZED", detected: true },
                { type: "NAME", match: "x", action: "BLOCKED", detected: true },
              ],
              regexes: [
                { name: "THAI_PHONE", match: "081-234-5678", regex: "r", action: "ANONYMIZED", detected: true },
                { name: "SECRET", match: "s", regex: "r", action: "BLOCKED", detected: true },
              ],
            },
            contentPolicy: { filters: [{ type: "VIOLENCE", confidence: "HIGH", action: "BLOCKED", detected: true }] },
          },
        ],
      }),
    );
    expect(result).toEqual({
      matches: [
        { text: "081-234-5678", label: "THAI_PHONE" },
        { text: "a@b.co", label: "EMAIL" },
      ],
      blocked: ["SECRET", "NAME", "VIOLENCE"],
    });
  });
});

describe("createBedrockGuard", () => {
  const image = { bytes: new Uint8Array([1, 2]), format: "jpeg" as const };

  it("sends the image as INPUT to the pinned Guardrail version and passes a clean image", async () => {
    const { guard, send } = guardWith(output({ action: "NONE" }));
    expect(await guard.screenImage(image)).toEqual({ ok: true, value: undefined });
    const command = send.mock.calls[0]?.[0] as ApplyGuardrailCommand;
    expect(command).toBeInstanceOf(ApplyGuardrailCommand);
    expect(command.input).toEqual({
      guardrailIdentifier: "gr-123",
      guardrailVersion: "1",
      source: "INPUT",
      content: [{ image: { format: "jpeg", source: { bytes: image.bytes } } }],
    });
  });

  it("refuses an image the content filters block, naming the categories", async () => {
    const { guard } = guardWith(
      output({
        action: "GUARDRAIL_INTERVENED",
        assessments: [{ contentPolicy: { filters: [{ type: "VIOLENCE", confidence: "HIGH", action: "BLOCKED" }] } }],
      }),
    );
    expect(await guard.screenImage(image)).toEqual({ ok: false, error: { kind: "blocked", message: "VIOLENCE" } });
  });

  it("falls back to the action reason when no assessment says why", async () => {
    const { guard } = guardWith(output({ action: "GUARDRAIL_INTERVENED", actionReason: "Guardrail blocked." }));
    expect(await guard.screenImage(image)).toEqual({ ok: false, error: { kind: "blocked", message: "Guardrail blocked." } });
  });

  it("treats throttling as transient", async () => {
    const { guard } = guardWith(throttled, throttled);
    expect(await guard.screenImage(image)).toMatchObject({ ok: false, error: { kind: "model_unavailable" } });
    expect(await guard.redact(data)).toMatchObject({ ok: false, error: { kind: "model_unavailable" } });
  });

  it("sends the free text as OUTPUT and masks what the Guardrail found", async () => {
    const { guard, send } = guardWith(
      output({
        action: "GUARDRAIL_INTERVENED",
        assessments: [
          {
            sensitiveInformationPolicy: {
              piiEntities: [],
              regexes: [
                { name: "THAI_PHONE", match: "081-234-5678", regex: "r", action: "ANONYMIZED" },
                { name: "THAI_NATIONAL_ID", match: "1-2345-67890-12-3", regex: "r", action: "ANONYMIZED" },
              ],
            },
          },
        ],
      }),
    );
    const result = await guard.redact(data);
    expect(result).toMatchObject({ ok: true, value: { masked: ["THAI_NATIONAL_ID", "THAI_PHONE"] } });
    expect(result.ok && result.value.data.garage_name).toBe("อู่ช่างเอก โทร {THAI_PHONE}");
    expect((send.mock.calls[0]?.[0] as ApplyGuardrailCommand).input).toMatchObject({
      source: "OUTPUT",
      content: [{ text: { text: "อู่ช่างเอก โทร 081-234-5678\nน้ำมันเครื่อง\nค่าแรง (ลูกค้า 1-2345-67890-12-3)" } }],
    });
  });

  it("labels a national ID as such even when the generic PHONE detector also flags it", async () => {
    // Seen against the deployed Guardrail: PHONE matched "1-2345-67890-12-3" too.
    const id = "1-2345-67890-12-3";
    const { guard } = guardWith(
      output({
        action: "GUARDRAIL_INTERVENED",
        assessments: [
          {
            sensitiveInformationPolicy: {
              piiEntities: [{ type: "PHONE", match: id, action: "ANONYMIZED" }],
              regexes: [{ name: "THAI_NATIONAL_ID", match: id, regex: "r", action: "ANONYMIZED" }],
            },
          },
        ],
      }),
    );
    const result = await guard.redact(data);
    expect(result.ok && result.value.data.items[1]?.name).toBe("ค่าแรง (ลูกค้า {THAI_NATIONAL_ID})");
  });

  it("keeps the data unchanged when nothing was found", async () => {
    const { guard } = guardWith(output({ action: "NONE" }));
    expect(await guard.redact(data)).toEqual({ ok: true, value: { data, masked: [] } });
  });

  it("does not call the Guardrail when there is no free text", async () => {
    const { guard, send } = guardWith();
    const empty = { ...data, garage_name: null, items: [] };
    expect(await guard.redact(empty)).toEqual({ ok: true, value: { data: empty, masked: [] } });
    expect(send).not.toHaveBeenCalled();
  });

  it("fails when the text policy blocks instead of masking", async () => {
    const { guard } = guardWith(
      output({
        action: "GUARDRAIL_INTERVENED",
        assessments: [{ sensitiveInformationPolicy: { piiEntities: [{ type: "PASSWORD", match: "x", action: "BLOCKED" }], regexes: [] } }],
      }),
    );
    expect(await guard.redact(data)).toEqual({ ok: false, error: { kind: "blocked", message: "PASSWORD" } });
  });
});
