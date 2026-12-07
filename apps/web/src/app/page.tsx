import Link from "next/link";
import { connection } from "next/server";
import { reminderFromConfirmed, type ReceiptDocument } from "@jodmubmib/domain";
import { StatusBadge } from "@/components/StatusBadge";
import { DEMO_USER_ID, documentStore } from "@/lib/document-store";

// Server Component: data is fetched on the server; no client JS is shipped for this list.
export default async function HomePage() {
  // Render per request: the data lives in DynamoDB, not in the build output.
  await connection();
  const docs = await (await documentStore()).list(DEMO_USER_ID);
  const reminders = docs
    .filter((d): d is Extract<ReceiptDocument, { status: "confirmed" }> => d.status === "confirmed")
    .map(reminderFromConfirmed)
    .filter((r) => r !== null)
    .sort((a, b) => b.dueMileage - a.dueMileage);
  const next = reminders[0];

  return (
    <div className="space-y-8">
      <section aria-labelledby="reminder-heading" className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
        <h1 id="reminder-heading" className="text-xl font-semibold">
          Next service
        </h1>
        {next ? (
          <p className="mt-2">
            Due at <strong>{next.dueMileage.toLocaleString("en-GB")} km</strong>{" "}
            <span className="text-[var(--muted)]">(last service {next.lastServiceDate})</span>
          </p>
        ) : (
          <p className="mt-2 text-[var(--muted)]">Confirm a receipt to get your first reminder.</p>
        )}
      </section>

      <section aria-labelledby="docs-heading">
        <h2 id="docs-heading" className="text-lg font-semibold">
          Receipts
        </h2>
        <ul className="mt-3 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card)]">
          {docs.map((doc) => (
            <li key={doc.id} className="flex items-center justify-between gap-4 p-4">
              <div>
                <p className="font-medium">{titleFor(doc)}</p>
                <p className="text-sm text-[var(--muted)]">
                  Uploaded <time dateTime={doc.uploadedAt}>{doc.uploadedAt.slice(0, 10)}</time>
                </p>
              </div>
              <div className="flex items-center gap-3">
                <StatusBadge status={doc.status} />
                {doc.status === "needs_review" && (
                  <Link href={`/documents/${doc.id}`} className="text-sm font-medium text-[var(--accent)] underline">
                    Review<span className="sr-only"> receipt from {doc.uploadedAt.slice(0, 10)}</span>
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function titleFor(doc: ReceiptDocument): string {
  switch (doc.status) {
    case "confirmed":
      return doc.data.garage_name ?? "Unknown garage";
    case "needs_review":
      return doc.extracted.garage_name ?? "Garage not detected";
    default:
      return "Receipt";
  }
}
