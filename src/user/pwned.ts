import { createHash } from "node:crypto";

/**
 * Has this password appeared in a known data breach? Uses Have I Been Pwned's free range API with
 * k-anonymity: only the first 5 hex characters of the SHA-1 hash leave the server, never the password.
 * Replaces Supabase's leaked-password protection, which needs a paid plan. Fails open: if the
 * service is slow or down, sign-up is never blocked by it.
 */
export async function isPwned(password: string, timeoutMs = 2000): Promise<boolean> {
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { "add-padding": "true", "user-agent": "tunetrek-api" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const body = await res.text();
    for (const line of body.split("\n")) {
      const [s, count] = line.trim().split(":");
      // Padding rows carry a count of 0.
      if (s === suffix && Number(count) > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const PWNED_MESSAGE = "This password has appeared in a data breach. Please choose a different one.";
