import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth/oauth";
import { currentUser } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Sign in · JodMubMib" };

const ERRORS: Record<string, string> = {
  failed: "Signing in did not complete. Please try again.",
  unavailable: "The sign-in service did not answer. Please try again in a moment.",
};

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const params = await searchParams;
  const next = safeNext(params.next);
  if (await currentUser()) redirect(next);
  const error = typeof params.error === "string" ? ERRORS[params.error] : undefined;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Sign in</h1>
      {error && (
        <p role="alert" className="rounded border border-[var(--accent)] p-3 text-sm">
          {error}
        </p>
      )}
      <p>Sign in to see your receipts. Accounts are created by invitation.</p>
      <p>
        {/* A plain link: next/link would prefetch it and start a sign-in nobody asked for. */}
        <a
          href={next === "/" ? "/auth/sign-in" : `/auth/sign-in?${new URLSearchParams({ next })}`}
          className="inline-block rounded bg-[var(--fg)] px-4 py-2 font-medium text-[var(--bg)]"
        >
          Continue to sign in
        </a>
      </p>
    </div>
  );
}
