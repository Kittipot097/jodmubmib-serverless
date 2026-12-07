"use client";

import { useActionState } from "react";
import type { ReceiptData } from "@jodmubmib/domain";
import { confirmAction, type ConfirmState } from "@/app/documents/[id]/actions";

type Field = "service_date" | "garage_name" | "mileage" | "total_amount";

const FIELDS: { name: Field; label: string; hint: string; inputMode?: "numeric" | "decimal" }[] = [
  { name: "service_date", label: "Service date", hint: "YYYY-MM-DD" },
  { name: "garage_name", label: "Garage name", hint: "Leave blank if not on the receipt" },
  { name: "mileage", label: "Odometer (km)", hint: "Required for your next-service reminder", inputMode: "numeric" },
  { name: "total_amount", label: "Total (THB)", hint: "Net amount paid", inputMode: "decimal" },
];

// Client Component: only the interactive form ships JS. Validation is authoritative on the server.
export function ReviewForm({ documentId, extracted }: { documentId: string; extracted: ReceiptData }) {
  const [state, formAction, pending] = useActionState<ConfirmState, FormData>(confirmAction, { status: "idle" });
  const fieldErrors = state.status === "error" && state.error.kind === "invalid_input" ? state.error.fieldErrors : {};
  const formError = state.status === "error" ? summary(state) : null;

  return (
    <form action={formAction} noValidate className="space-y-5">
      <input type="hidden" name="documentId" value={documentId} />

      <div role="alert" aria-live="assertive">
        {formError && (
          <p className="rounded border border-[var(--accent)] p-3 text-sm">
            <strong>Could not confirm:</strong> {formError}
          </p>
        )}
      </div>

      {FIELDS.map(({ name, label, hint, inputMode }) => {
        const error = fieldErrors[name];
        const value = extracted[name];
        return (
          <div key={name}>
            <label htmlFor={name} className="block font-medium">
              {label}
            </label>
            <p id={`${name}-hint`} className="text-sm text-[var(--muted)]">
              {hint}
            </p>
            <input
              id={name}
              name={name}
              defaultValue={value === null ? "" : String(value)}
              inputMode={inputMode}
              aria-describedby={error ? `${name}-hint ${name}-error` : `${name}-hint`}
              aria-invalid={error ? true : undefined}
              className="mt-1 w-full rounded border border-[var(--border)] bg-[var(--card)] px-3 py-2"
            />
            {error && (
              <p id={`${name}-error`} className="mt-1 text-sm font-medium text-[var(--accent)]">
                {error}
              </p>
            )}
          </div>
        );
      })}

      <button
        type="submit"
        disabled={pending}
        className="rounded bg-[var(--fg)] px-4 py-2 font-medium text-[var(--bg)] disabled:opacity-60"
      >
        {pending ? "Confirming…" : "Confirm receipt"}
      </button>
    </form>
  );
}

function summary(state: Extract<ConfirmState, { status: "error" }>): string {
  const e = state.error;
  switch (e.kind) {
    case "invalid_input":
      return "Please fix the highlighted fields.";
    case "missing_required_field":
      return e.field === "mileage"
        ? "Odometer reading is needed to schedule your next service."
        : "Service date is needed to schedule your next service.";
    case "not_found":
      return "This receipt no longer exists.";
    case "invalid_transition":
      return "This receipt has already been processed.";
    case "conflict":
      return "This receipt was just updated elsewhere. Go back to the list to see its current state.";
  }
}
