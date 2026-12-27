import Link from "next/link";
import { notFound } from "next/navigation";
import { ReviewForm } from "@/components/ReviewForm";
import { StatusBadge } from "@/components/StatusBadge";
import { requireUser } from "@/lib/auth/session";
import { documentStore } from "@/lib/document-store";

export default async function DocumentPage({ params }: PageProps<"/documents/[id]">) {
  const { id } = await params;
  const user = await requireUser(`/documents/${id}`);
  const doc = await (await documentStore(user)).get(id);
  if (!doc) notFound();

  return (
    <div className="space-y-6">
      <p>
        <Link href="/" className="text-sm underline">
          ← All receipts
        </Link>
      </p>
      <div className="flex items-center gap-3">
        <h1 className="text-xl font-semibold">Review receipt</h1>
        <StatusBadge status={doc.status} />
      </div>

      {doc.status === "needs_review" ? (
        <>
          <section aria-labelledby="items-heading">
            <h2 id="items-heading" className="font-semibold">
              Items the AI found
            </h2>
            <table className="mt-2 w-full text-left text-sm">
              <caption className="sr-only">Extracted line items</caption>
              <thead>
                <tr className="border-b border-[var(--border)]">
                  <th scope="col" className="py-2">Item</th>
                  <th scope="col">Type</th>
                  <th scope="col" className="text-right">Qty</th>
                  <th scope="col" className="text-right">Unit price (THB)</th>
                </tr>
              </thead>
              <tbody>
                {doc.extracted.items.map((item, i) => (
                  <tr key={i} className="border-b border-[var(--border)]">
                    <td className="py-2">{item.name}</td>
                    <td>{item.category === "part" ? "Part" : "Labour"}</td>
                    <td className="text-right">{item.qty ?? "—"}</td>
                    <td className="text-right">{item.unit_price?.toLocaleString("en-GB") ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <ReviewForm documentId={doc.id} extracted={doc.extracted} />
        </>
      ) : (
        <p className="text-[var(--muted)]">This receipt does not need review.</p>
      )}
    </div>
  );
}
