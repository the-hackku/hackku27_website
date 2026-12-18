import { passkeyClient } from "@better-auth/passkey/client";
import {
  adminClient,
  customSessionClient,
  emailOTPClient,
  inferAdditionalFields,
  organizationClient,
  twoFactorClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type { auth } from "@/lib/auth/auth";
import { devSeedLoginClient } from "@/lib/auth/dev-seed-login-client";
import { ac, orgAc, orgRoles, roles } from "@/lib/auth/permissions";

export const authClient = createAuthClient({
  plugins: [
    inferAdditionalFields<typeof auth>(),
    emailOTPClient(),
    twoFactorClient(),
    customSessionClient<typeof auth>(),
    passkeyClient(),
    adminClient({
      ac,
      roles: {
        hacker: roles.hacker,
        visitor: roles.visitor,
        mentor: roles.mentor,
        judge: roles.judge,
        bronze_sponsor: roles.bronze_sponsor,
        silver_sponsor: roles.silver_sponsor,
        gold_sponsor: roles.gold_sponsor,
        volunteer: roles.volunteer,
        writer: roles.writer,
        admin: roles.admin,
      },
    }),
    organizationClient({
      ac: orgAc,
      roles: orgRoles,
    }),
    ...(process.env.NODE_ENV === "development" ? [devSeedLoginClient()] : []),
  ],
});

export const { useSession } = authClient;
