import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SignOutButton } from "@/components/SignOutButton";
import "./globals.css";

export const metadata: Metadata = {
  title: "JodMubMib Serverless",
  description: "Car maintenance receipts, read by AI and confirmed by you.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:rounded focus:bg-[var(--card)] focus:px-3 focus:py-2"
        >
          Skip to main content
        </a>
        <header className="border-b border-[var(--border)]">
          <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
            <a href="/" className="text-lg font-semibold">
              JodMubMib
            </a>
            <SignOutButton />
          </div>
        </header>
        <main id="main" className="mx-auto max-w-3xl px-4 py-8">
          {children}
        </main>
      </body>
    </html>
  );
}
