import { headers } from "next/headers";
import { TURNSTILE_TEST_SECRET, type TurnstileAction } from "@/types/turnstile";

interface SiteverifyResponse {
  success?: boolean;
  action?: string;
  hostname?: string;
  "error-codes"?: string[];
}

const VERIFICATION_FAILED_ERROR =
  "Bot verification failed. Please refresh and try again.";

async function getClientIp(): Promise<string | undefined> {
  try {
    const reqHeaders = await headers();
    const cfConnectingIp = reqHeaders.get("cf-connecting-ip")?.trim();
    if (cfConnectingIp) {
      return cfConnectingIp;
    }
    const forwardedFor = reqHeaders.get("x-forwarded-for");
    if (forwardedFor) {
      const firstIp = forwardedFor.split(",")[0]?.trim();
      if (firstIp) {
        return firstIp;
      }
    }
    const realIp = reqHeaders.get("x-real-ip")?.trim();
    if (realIp) {
      return realIp;
    }
  } catch {
    // Ignore when called outside a Next.js request context (e.g., unit tests)
  }
  return undefined;
}

export { TURNSTILE_ACTIONS, type TurnstileAction } from "@/types/turnstile";

export const TURNSTILE_SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileVerificationResult =
  | { success: true }
  | { success: false; error: string };

/**
 * Canonical Cloudflare Turnstile server-side verification (`siteverify`).
 * Requires `success === true`, matching `action`, and an approved `hostname`
 * from `TURNSTILE_HOSTNAMES`.
 */
export async function verifyTurnstileToken({
  token,
  expectedAction,
}: {
  token: string | undefined | null;
  expectedAction: TurnstileAction;
}): Promise<TurnstileVerificationResult> {
  const secret = process.env.TURNSTILE_SECRET?.trim();
  const expectedHostnames = new Set(
    (process.env.TURNSTILE_HOSTNAMES ?? "")
      .split(",")
      .map((hostname) => hostname.trim())
      .filter(Boolean),
  );

  if (
    !secret ||
    typeof token !== "string" ||
    token.length === 0 ||
    token.length > 2048 ||
    expectedHostnames.size === 0
  ) {
    return { success: false, error: VERIFICATION_FAILED_ERROR };
  }

  const clientIp = await getClientIp();
  const body = new URLSearchParams({
    secret,
    response: token,
    ...(clientIp ? { remoteip: clientIp } : {}),
  });

  let result: SiteverifyResponse;
  try {
    const response = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body,
    });
    if (!response.ok) {
      return { success: false, error: VERIFICATION_FAILED_ERROR };
    }
    result = (await response.json()) as SiteverifyResponse;
  } catch {
    return { success: false, error: VERIFICATION_FAILED_ERROR };
  }

  if (result.success !== true) {
    return { success: false, error: VERIFICATION_FAILED_ERROR };
  }

  // Cloudflare's dummy always-pass test secret returns hostname "example.com" and empty action.
  const isDummyTestSecret =
    process.env.NODE_ENV !== "production" && secret === TURNSTILE_TEST_SECRET;

  if (
    !isDummyTestSecret &&
    (result.action !== expectedAction ||
      typeof result.hostname !== "string" ||
      !expectedHostnames.has(result.hostname))
  ) {
    return { success: false, error: VERIFICATION_FAILED_ERROR };
  }

  return { success: true };
}
