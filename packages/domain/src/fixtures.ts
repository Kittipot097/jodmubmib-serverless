import type { ReceiptDocument } from "./document";

/**
 * Sample data used by the web app until the AppSync API exists (W2), and by tests.
 * All names and numbers are invented.
 */
export const sampleDocuments: ReceiptDocument[] = [
  {
    status: "confirmed",
    id: "doc_01",
    userId: "user_demo",
    imageKey: "uploads/user_demo/doc_01.jpg",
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
    id: "doc_02",
    userId: "user_demo",
    imageKey: "uploads/user_demo/doc_02.jpg",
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
    id: "doc_03",
    userId: "user_demo",
    imageKey: "uploads/user_demo/doc_03.jpg",
    uploadedAt: "2026-12-02T14:05:00.000Z",
    attempt: 1,
  },
];
