import Link from "next/link";
import { connection } from "next/server";
import type { ReceiptDocument } from "@jodmubmib/domain";
import { AutoRefresh } from "@/components/AutoRefresh";
import { StatusBadge } from "@/components/StatusBadge";
import { UploadForm } from "@/components/UploadForm";
import { requireUser } from "@/lib/auth/session";
import { documentStore } from "@/lib/document-store";
import { isProcessing, parseDocumentId } from "@/lib/upload";

// Server Component: data is fetched on the server. Only the upload form and the refresher ship JS.
export default async function HomePage({ searchParams }: PageProps<"/">) {
  // Render per request: the data lives in DynamoDB, not in the build output.
  await connection();
  const justUploaded = parseDocumentId((await searchParams).uploaded);
  const store = await documentStore(await requireUser());
  const [docs, next] = await Promise.all([store.list(), store.nextReminder()]);
  const processing = isProcessing(docs, justUploaded);
  const arriving = justUploaded !== null && !docs.some((d) => d.id === justUploaded);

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

      <section aria-labelledby="upload-heading">
        <h2 id="upload-heading" className="text-lg font-semibold">
          Add a receipt
        </h2>
        <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
          <UploadForm />
        </div>
      </section>

      <section aria-labelledby="docs-heading">
        <h2 id="docs-heading" className="text-lg font-semibold">
          Receipts
        </h2>
        {processing && (
          <>
            <AutoRefresh />
            <p className="mt-1 text-sm text-[var(--muted)]">This list updates by itself while receipts are being read.</p>
          </>
        )}
        <ul className="mt-3 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card)]">
          {arriving && (
            <li className="flex items-center justify-between gap-4 p-4">
              <p className="font-medium">New receipt</p>
              <span className="inline-block rounded-full border border-[var(--border)] px-2 py-0.5 text-xs font-medium">Uploading…</span>
            </li>
          )}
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
