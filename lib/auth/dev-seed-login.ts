import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { isSeedEmail } from "@/lib/auth/dev-seed-login-client";

export const devSeedLogin = () => {
  return {
    id: "dev-seed-login",
    endpoints: {
      devSeedLogin: createAuthEndpoint(
        "/dev-seed-login",
        {
          method: "POST",
          body: z.object({
            email: z.email(),
          }),
        },
        async (ctx) => {
          if (process.env.NODE_ENV !== "development") {
            throw new APIError("NOT_FOUND", {
              message: "Not found",
            });
          }

          const email = ctx.body.email.trim().toLowerCase();
          if (!isSeedEmail(email)) {
            throw new APIError("BAD_REQUEST", {
              message: "Only @seed.hackku.org emails are allowed.",
            });
          }

          const found =
            await ctx.context.internalAdapter.findUserByEmail(email);
          if (!found) {
            throw new APIError("NOT_FOUND", {
              message: "Seed user not found.",
            });
          }

          const session = await ctx.context.internalAdapter.createSession(
            found.user.id,
          );
          await setSessionCookie(ctx, {
            session,
            user: found.user,
          });

          return ctx.json({
            token: session.token,
            user: found.user,
          });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
};
