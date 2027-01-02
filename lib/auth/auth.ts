import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { passkey } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import {
  admin,
  customSession,
  emailOTP,
  genericOAuth,
  organization,
  twoFactor,
} from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { forbidden, unauthorized } from "next/navigation";
import { jsx } from "react/jsx-runtime";
import MagicLink from "@/components/email/MagicLink";
import {
  account as accountTable,
  invitation as invitationTable,
  member as memberTable,
  organization as organizationTable,
  passkey as passkeyTable,
  session as sessionTable,
  twoFactor as twoFactorTable,
  user as userTable,
  verification as verificationTable,
} from "@/db/schema";
import { devSeedLogin } from "@/lib/auth/dev-seed-login";
import { ac, roles } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { getStandaloneFormatter, getStandaloneTranslator } from "@/lib/i18n";
import { resend } from "@/lib/resend";
import type { MLHUserProfile } from "@/types/oauth/mymlh";

type PermissionMap = {
  [Resource in keyof typeof ac.statements]?: (typeof ac.statements)[Resource][number][];
};

interface GetAuthorizedSessionOptions {
  skipCache?: boolean;
}

const PHONE_NUMBER_PREFIX_REGEX = /^\+/;

export const auth = betterAuth({
  appName: "HackKU",
  advanced: {
    database: {
      joins: true,
    },
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: userTable,
      account: accountTable,
      session: sessionTable,
      verification: verificationTable,
      twoFactor: twoFactorTable,
      passkey: passkeyTable,
      organization: organizationTable,
      member: memberTable,
      invitation: invitationTable,
    },
  }),
  user: {
    additionalFields: {
      prefillData: {
        type: "json",
        required: false,
        defaultValue: null,
        input: true,
      },
      isRegistered: {
        type: "boolean",
        required: true,
        input: false,
        defaultValue: false,
      },
      role: {
        type: "string",
        required: true,
        input: false,
        defaultValue: "HACKER",
      },
    },
  },
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: ["google", "github", "discord", "mymlh"],
      // This is hooked to allow orphaned User records to be linked to a new account, but still blocks normal implicit linking.
      // This should be re-evaluated in the future when all users have a linked account.
      disableImplicitLinking: false,
    },
  },
  socialProviders: {
    google: {
      clientId: process.env.AUTH_GOOGLE_ID,
      clientSecret: process.env.AUTH_GOOGLE_SECRET,
      mapProfileToUser: (profile) => {
        return {
          name: profile.name,
          email: profile.email,
          prefillData: {
            firstName: profile.given_name,
            lastName: profile.family_name,
          },
        };
      },
    },
    github: {
      clientId: process.env.AUTH_GITHUB_ID,
      clientSecret: process.env.AUTH_GITHUB_SECRET,
      scope: ["user", "user:email"],
      mapProfileToUser: (profile) => {
        let firstName = "";
        let lastName = "";
        if (profile.name) {
          const cleanName = profile.name.trim();
          const firstSpace = cleanName.indexOf(" ");
          if (firstSpace === -1) {
            firstName = cleanName;
          } else {
            firstName = cleanName.slice(0, firstSpace + 1);
            lastName = cleanName.slice(firstSpace + 1);
          }
        }
        return {
          name: profile.login,
          email: profile.email ?? `${profile.id}@placeholder.github.com`,
          prefillData: {
            firstName,
            lastName,
          },
        };
      },
    },
    discord: {
      clientId: process.env.AUTH_DISCORD_ID,
      clientSecret: process.env.AUTH_DISCORD_SECRET,
      scope: ["identify", "email", "guilds"],
      mapProfileToUser: (profile) => {
        return {
          name: profile.username,
          email: profile.email ?? `${profile.id}@placeholder.discord.com`,
        };
      },
    },
  },
  plugins: [
    genericOAuth({
      config: [
        {
          providerId: "mymlh",
          clientId: process.env.AUTH_MYMLH_ID,
          clientSecret: process.env.AUTH_MYMLH_SECRET,
          authorizationUrl: "https://my.mlh.io/oauth/authorize",
          tokenUrl: "https://my.mlh.io/oauth/token",
          userInfoUrl: "https://api.mlh.com/v4/users/me?expand[]=education",
          // Explicitly type the profile argument using the interface:
          mapProfileToUser: (profile) => {
            const p = profile as unknown as MLHUserProfile;
            const currentEducation = p.education?.find((edu) => edu.current);

            return {
              name: `${p.first_name} ${p.last_name}`.trim(),
              email: p.email,
              emailVerified: true,
              firstName: p.first_name,
              lastName: p.last_name,
              phoneNumber:
                p.phone_number?.replace(PHONE_NUMBER_PREFIX_REGEX, "") ?? null,
              age: p.profile?.age ?? null,
              genderIdentity: p.profile?.gender ?? null,
              countryOfResidence: p.profile?.country_of_residence ?? null,
              currentSchool: currentEducation?.school_name ?? null,
              major: currentEducation?.major ?? null,
            };
          },
        },
      ],
    }),
    emailOTP({
      expiresIn: 600, // 10 minutes
      sendVerificationOTP: async ({ email, otp }) => {
        const [t, format] = await Promise.all([
          getStandaloneTranslator("email.magicLink"),
          getStandaloneFormatter(),
        ]);
        const now = new Date();
        const timestamp = format.dateTime(now, "dateTimeShort");
        const year = format.dateTime(now, { year: "numeric" });

        await resend.emails.send({
          from: "signin@auth.hackku.org",
          to: email,
          subject: t("subject"),
          react: jsx(MagicLink, {
            email,
            otp,
            strings: {
              header: t("header"),
              heading: t("heading"),
              intro: t("intro"),
              button: t("button"),
              pinIntro: t("pinIntro"),
              expiry: t("expiry", { minutes: 10 }),
              generatedAt: t("generatedAt", { timestamp }),
              ignoreNotice: t("ignoreNotice"),
              copyright: t("copyright", { year }),
            },
          }),
        });
      },
    }),
    twoFactor({
      allowPasswordless: true,
    }),
    passkey({
      rpID: "hackku.org",
      rpName: "HackKU",
    }),
    // biome-ignore lint/suspicious/useAwait: Better Auth requires this to return a Promise
    customSession(async ({ user, session }) => {
      const typedUser = user as typeof user & {
        isRegistered: boolean;
        twoFactorEnabled: boolean;
        role: "hacker" | "mentor" | "judge" | "sponsor" | "volunteer" | "admin";
      };
      return {
        session: {
          ...session,
          isRegistered: typedUser.isRegistered,
          role: typedUser.role,
          twoFactorEnabled: typedUser.twoFactorEnabled,
        },
      };
    }),
    admin({
      ac,
      roles: {
        hacker: roles.hacker,
        mentor: roles.mentor,
        judge: roles.judge,
        bronze_sponsor: roles.bronze_sponsor,
        silver_sponsor: roles.silver_sponsor,
        gold_sponsor: roles.gold_sponsor,
        volunteer: roles.volunteer,
        writer: roles.writer,
        admin: roles.admin,
      },
      defaultRole: "hacker",
    }),
    organization({
      allowUserToCreateOrganization: true,
    }),
    ...(process.env.NODE_ENV === "development" ? [devSeedLogin()] : []),
  ],
  onAPIError: {
    errorURL: "/auth-error",
  },
  databaseHooks: {
    account: {
      create: {
        before: async (acc, ctx) => {
          // This is a temporary hook to allow orphaned User records to be linked to a new account, but still block normal implicit linking.
          if (ctx?.context.session) {
            return {
              data: {
                ...acc,
              },
            };
          }
          const existingAccounts = await db.$count(
            accountTable,
            eq(accountTable.userId, acc.userId),
          );
          if (existingAccounts === 0) {
            return {
              data: {
                ...acc,
              },
            };
          }
          const tAuth = await getStandaloneTranslator("auth");
          throw new APIError("BAD_REQUEST", {
            message: tAuth("errors.accountAlreadyLinked"),
          });
        },
      },
    },
  },
});

export async function getAuthorizedSession(
  options: GetAuthorizedSessionOptions,
  resources?: PermissionMap,
): Promise<NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: options.skipCache ?? false },
  });
  if (!session) {
    unauthorized();
  }
  if (session.session.role === "admin" && !session.session.twoFactorEnabled) {
    forbidden();
  }
  if (!resources || Object.keys(resources).length === 0) {
    return session;
  }
  const data = await auth.api.userHasPermission({
    body: {
      userId: session?.session.userId,
      permissions: resources,
    },
  });
  if (data.success) {
    return session;
  }
  forbidden();
}

export async function getAuthorizedAdminSessionNoThrow(
  options: GetAuthorizedSessionOptions,
  resources: PermissionMap,
): Promise<Awaited<ReturnType<typeof auth.api.getSession>>> {
  try {
    return await getAuthorizedSession(options, resources);
  } catch {
    return null;
  }
}
