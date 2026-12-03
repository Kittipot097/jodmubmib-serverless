import type { DocumentStatus } from "@jodmubmib/domain";
import { assertNever } from "@jodmubmib/domain";

const label = (status: DocumentStatus): string => {
  switch (status) {
    case "uploaded":
      return "Uploaded";
    case "extracting":
      return "Reading receipt…";
    case "needs_review":
      return "Needs your review";
    case "confirmed":
      return "Confirmed";
    case "failed":
      return "Could not read";
    default:
      return assertNever(status);
  }
};

/** Status is conveyed by text, not colour alone (WCAG 1.4.1). */
export function StatusBadge({ status }: { status: DocumentStatus }) {
  return (
    <span className="inline-block rounded-full border border-[var(--border)] px-2 py-0.5 text-xs font-medium">
      {label(status)}
    </span>
  );
}
