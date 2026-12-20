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
          const user =
            found?.user ??
            (await ctx.context.internalAdapter.createUser(
              {
                email,
                emailVerified: true,
                name: email.split("@")[0] || "Seed User",
              },
              { method: "dev-seed-login" },
            ));

          const session = await ctx.context.internalAdapter.createSession(
            user.id,
          );
          await setSessionCookie(ctx, {
            session,
            user,
          });

          return ctx.json({
            token: session.token,
            user,
          });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
};
