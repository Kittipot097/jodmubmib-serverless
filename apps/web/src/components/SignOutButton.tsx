import { signOut } from "@/lib/auth/actions";
import { authConfig } from "@/lib/auth/config";
import { currentUser } from "@/lib/auth/session";

/** Shown to a signed-in user; on sample data there is nothing to sign out of. */
export async function SignOutButton() {
  if (!authConfig() || !(await currentUser())) return null;
  return (
    <form action={signOut}>
      <button type="submit" className="min-h-6 text-sm underline">
        Sign out
      </button>
    </form>
  );
}
