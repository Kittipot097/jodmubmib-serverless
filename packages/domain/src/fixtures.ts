import type { ReceiptDocument } from "./document";
import { documentId } from "./ids";

/** A fixed ULID for a fixture, so fixtures sort among real uploads by their upload time. */
const fixtureId = (uploadedAt: string, n: number) => documentId(Date.parse(uploadedAt), new Uint8Array(10).fill(n));

/** Ids of the demo user's sample receipts, by their state after a reset. */
export const DEMO_IDS = {
  confirmed: fixtureId("2026-09-14T03:12:00.000Z", 1),
  needsReview: fixtureId("2026-11-28T09:40:00.000Z", 2),
  extracting: fixtureId("2026-12-02T14:05:00.000Z", 3),
} as const;

/**
 * Sample data for the web app's in-memory store, the demo reset script and tests.
 * All names and numbers are invented.
 */
export const sampleDocuments: ReceiptDocument[] = [
  {
    status: "confirmed",
    id: DEMO_IDS.confirmed,
    userId: "user_demo",
    imageKey: `uploads/user_demo/${DEMO_IDS.confirmed}.jpg`,
    uploadedAt: "2026-09-14T03:12:00.000Z",
    confirmedAt: "2026-09-14T03:15:40.000Z",
    data: {
      service_date: "2026-09-14",
      garage_name: "Somchai Auto Service",
      mileage: 45_200,
      total_amount: 1_850,
      items: [
        { category: "part", name: "Engine oil 5W-30 (4L)", qty: 1, unit_price: 1_200 },
        { category: "part", name: "Oil filter", qty: 1, unit_price: 250 },
        { category: "labor", name: "Oil change labour", qty: 1, unit_price: 400 },
      ],
    },
  },
  {
    status: "needs_review",
    id: DEMO_IDS.needsReview,
    userId: "user_demo",
    imageKey: `uploads/user_demo/${DEMO_IDS.needsReview}.jpg`,
    uploadedAt: "2026-11-28T09:40:00.000Z",
    extracted: {
      service_date: "2026-11-28",
      garage_name: null,
      mileage: 52_310,
      total_amount: 3_400,
      items: [
        { category: "part", name: "Front brake pads", qty: 1, unit_price: 2_600 },
        { category: "labor", name: "Brake service labour", qty: null, unit_price: 800 },
      ],
    },
  },
  {
    status: "extracting",
    id: DEMO_IDS.extracting,
    userId: "user_demo",
    imageKey: `uploads/user_demo/${DEMO_IDS.extracting}.jpg`,
    uploadedAt: "2026-12-02T14:05:00.000Z",
    attempt: 1,
  },
];
