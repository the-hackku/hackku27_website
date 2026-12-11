import type { BetterAuthClientPlugin } from "better-auth/client";
import type { devSeedLogin } from "@/lib/auth/dev-seed-login";

export const SEED_EMAIL_DOMAIN = "@seed.hackku.org";

export function isSeedEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(SEED_EMAIL_DOMAIN);
}

export const devSeedLoginClient = () => {
  return {
    id: "dev-seed-login",
    $InferServerPlugin: {} as ReturnType<typeof devSeedLogin>,
  } satisfies BetterAuthClientPlugin;
};
