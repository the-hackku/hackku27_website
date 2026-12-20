import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2";
import { passkey } from "@better-auth/passkey";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import {
  admin,
  customSession,
  emailOTP,
  genericOAuth,
  organization,
  twoFactor,
} from "better-auth/plugins";
import { and, eq, ne, sql } from "drizzle-orm";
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
import {
  ac,
  isOrgManagerRole,
  orgAc,
  orgRoles,
  roles,
} from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { resend } from "@/lib/resend";
import {
  GROUP_COOKIE_MAX_AGE_SECONDS,
  GROUP_JOIN_CODE_COOKIE,
  GROUP_NEW_USER_COOKIE,
} from "@/types/client-constants";
import type { MLHUserProfile } from "@/types/oauth/mymlh";
import {
  GROUP_REGISTRATION_METADATA_TYPE,
  generateGroupJoinCode,
  groupRegistrationMetadataSchema,
  isGroupRegistrationMetadata,
  parseGroupRegistrationMetadata,
} from "@/types/schemas/groupRegistrationOrg";

type PermissionMap = {
  [Resource in keyof typeof ac.statements]?: (typeof ac.statements)[Resource][number][];
};

interface GetAuthorizedSessionOptions {
  skipCache?: boolean;
}

const PHONE_NUMBER_PREFIX_REGEX = /^\+/;

function getCookieFromHeader(
  cookieHeader: string | null | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const prefix = `${cookieName}=`;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      try {
        return decodeURIComponent(trimmed.slice(prefix.length));
      } catch {
        return trimmed.slice(prefix.length);
      }
    }
  }
  return null;
}

function parseMetadataInput(raw: unknown): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") {
    return raw as Record<string, unknown>;
  }
  return null;
}

async function assertSingleGroupRegistrationMembership(
  userId: string,
  targetOrganizationId: string,
  memberRole: string,
): Promise<void> {
  if (isOrgManagerRole(memberRole)) {
    return;
  }

  const targetOrg = await db.query.organization.findFirst({
    where: { id: targetOrganizationId },
    columns: { id: true, metadata: true },
  });
  const parsedGroupMeta = parseGroupRegistrationMetadata(targetOrg?.metadata);
  if (!(targetOrg && parsedGroupMeta)) {
    return;
  }

  if (parsedGroupMeta.headCount !== undefined) {
    const orgMembers = await db
      .select({ role: memberTable.role })
      .from(memberTable)
      .where(eq(memberTable.organizationId, targetOrganizationId));
    const currentStudentCount = orgMembers.filter(
      (row) => !isOrgManagerRole(row.role),
    ).length;
    if (currentStudentCount >= parsedGroupMeta.headCount) {
      throw new APIError("CONFLICT", {
        message:
          "This group registration has reached its maximum head count and is no longer accepting new members.",
      });
    }
  }

  const existingGroupMemberships = await db
    .select({
      memberId: memberTable.id,
      memberRole: memberTable.role,
      organizationId: memberTable.organizationId,
    })
    .from(memberTable)
    .innerJoin(
      organizationTable,
      eq(memberTable.organizationId, organizationTable.id),
    )
    .where(
      and(
        eq(memberTable.userId, userId),
        ne(memberTable.organizationId, targetOrganizationId),
        sql`(${organizationTable.metadata}->>'type') = ${GROUP_REGISTRATION_METADATA_TYPE}`,
      ),
    );

  const hasExistingStudentGroup = existingGroupMemberships.some(
    (row) => !isOrgManagerRole(row.memberRole),
  );
  if (hasExistingStudentGroup) {
    throw new APIError("CONFLICT", {
      message:
        "You are already a member of another group registration. Contact your current group leader to be removed first.",
    });
  }
}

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
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // 24 hours
    cookieCache: {
      enabled: true,
      maxAge: 5 * 60, // 5 minutes
      strategy: "jwe",
    },
  },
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
        defaultValue: "hacker",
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
      sendVerificationOTP: async ({ email, otp }, request) => {
        const joinCode = getCookieFromHeader(
          request?.headers?.get("cookie"),
          GROUP_JOIN_CODE_COOKIE,
        );
        const callbackURL = joinCode
          ? `/register/group/${encodeURIComponent(joinCode)}`
          : undefined;
        await resend.emails.send({
          from: "signin@auth.hackku.org",
          to: email,
          subject: "Your HackKU Sign-In Link",
          react: jsx(MagicLink, { email, otp, callbackURL }),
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
        role: keyof typeof roles;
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
      defaultRole: "hacker",
    }),
    organization({
      ac: orgAc,
      roles: orgRoles,
      creatorRole: "org_owner",
      allowUserToCreateOrganization: true,
      organizationHooks: {
        beforeCreateOrganization: async ({ organization: orgInput, user }) => {
          const parsedMeta = parseMetadataInput(orgInput.metadata);
          if (!isGroupRegistrationMetadata(parsedMeta)) {
            return { data: orgInput };
          }

          const permissionCheck = await auth.api.userHasPermission({
            body: {
              userId: user.id,
              permissions: { group_registrations: ["create"] },
            },
          });
          if (!permissionCheck.success) {
            throw new APIError("FORBIDDEN", {
              message:
                "You do not have permission to create a group registration.",
            });
          }

          const validated = groupRegistrationMetadataSchema.safeParse({
            ...parsedMeta,
            registrationType: parsedMeta.registrationType ?? "participating",
            type: GROUP_REGISTRATION_METADATA_TYPE,
          });
          if (!validated.success) {
            throw new APIError("BAD_REQUEST", {
              message:
                validated.error.issues[0]?.message ??
                "Invalid group registration metadata.",
            });
          }

          const slug =
            orgInput.slug && orgInput.slug.trim().length > 0
              ? orgInput.slug.trim().toLowerCase()
              : generateGroupJoinCode(orgInput.name ?? "group");

          return {
            data: {
              ...orgInput,
              slug,
              metadata: validated.data,
            },
          };
        },
        beforeUpdateOrganization: async ({ organization: orgUpdate, user }) => {
          if (orgUpdate.metadata === undefined) {
            return { data: orgUpdate };
          }
          const incomingMeta = parseMetadataInput(orgUpdate.metadata);
          const existingOrg = orgUpdate.id
            ? await db.query.organization.findFirst({
                where: { id: orgUpdate.id },
                columns: { id: true, metadata: true },
              })
            : null;
          const existingIsGroup = isGroupRegistrationMetadata(
            existingOrg?.metadata,
          );
          const incomingIsGroup = isGroupRegistrationMetadata(incomingMeta);

          if (!(existingIsGroup || incomingIsGroup)) {
            return { data: orgUpdate };
          }

          if (existingIsGroup !== incomingIsGroup) {
            const permissionCheck = await auth.api.userHasPermission({
              body: {
                userId: user.id,
                permissions: { group_registrations: ["manage"] },
              },
            });
            if (!permissionCheck.success) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Cannot change whether an organization is a group registration.",
              });
            }
          }

          if (incomingIsGroup) {
            const validated =
              groupRegistrationMetadataSchema.safeParse(incomingMeta);
            if (!validated.success) {
              throw new APIError("BAD_REQUEST", {
                message:
                  validated.error.issues[0]?.message ??
                  "Invalid group registration metadata.",
              });
            }
            return {
              data: {
                ...orgUpdate,
                metadata: validated.data,
              },
            };
          }

          return { data: orgUpdate };
        },
        beforeAddMember: async ({ member: memberInput }) => {
          await assertSingleGroupRegistrationMembership(
            memberInput.userId,
            memberInput.organizationId,
            memberInput.role,
          );
          return { data: memberInput };
        },
        beforeRemoveMember: async ({
          member: targetMember,
          organization: targetOrg,
          user: actingUser,
        }) => {
          if (!isGroupRegistrationMetadata(targetOrg.metadata)) {
            return;
          }
          const permissionCheck = await auth.api.userHasPermission({
            body: {
              userId: actingUser.id,
              permissions: { group_registrations: ["manage"] },
            },
          });
          if (permissionCheck.success) {
            return;
          }
          const actingMembership = await db.query.member.findFirst({
            where: {
              organizationId: targetOrg.id,
              userId: actingUser.id,
            },
            columns: { role: true },
          });
          if (
            !(actingMembership && isOrgManagerRole(actingMembership.role)) ||
            targetMember.userId === actingUser.id
          ) {
            throw new APIError("FORBIDDEN", {
              message:
                "Only group managers or administrators can remove members from a group registration.",
            });
          }
        },
      },
    }),
    ...(process.env.NODE_ENV === "development" ? [devSeedLogin()] : []),
  ],
  onAPIError: {
    errorURL: "/auth-error",
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/organization/leave") {
        const body = ctx.body as { organizationId?: string } | undefined;
        if (body?.organizationId) {
          const targetOrg = await db.query.organization.findFirst({
            where: { id: body.organizationId },
            columns: { id: true, metadata: true },
          });
          if (targetOrg && isGroupRegistrationMetadata(targetOrg.metadata)) {
            throw new APIError("FORBIDDEN", {
              message:
                "Members cannot leave a group registration. Contact your group leader to be removed.",
            });
          }
        }
      }
    }),
  },
  databaseHooks: {
    user: {
      create: {
        // biome-ignore lint/suspicious/useAwait: Better Auth databaseHooks expects a Promise return
        after: async (createdUser, ctx) => {
          const joinCode = ctx?.getCookie?.(GROUP_JOIN_CODE_COOKIE);
          if (joinCode && ctx?.setCookie) {
            ctx.setCookie(
              GROUP_NEW_USER_COOKIE,
              `${createdUser.id}:${joinCode}`,
              {
                httpOnly: true,
                sameSite: "lax",
                path: "/",
                maxAge: GROUP_COOKIE_MAX_AGE_SECONDS,
                secure: process.env.NODE_ENV === "production",
              },
            );
          }
        },
      },
    },
    member: {
      create: {
        before: async (memberRecord: {
          userId: string;
          organizationId: string;
          role: string;
        }) => {
          await assertSingleGroupRegistrationMembership(
            memberRecord.userId,
            memberRecord.organizationId,
            memberRecord.role,
          );
          return { data: memberRecord };
        },
      },
    },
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
          throw new APIError("BAD_REQUEST", {
            message:
              "Please sign in with an account already that is already linked to your profile.",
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
