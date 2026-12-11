import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { APIError } from "better-auth/api";
import { db } from "@/lib/db";

class UnauthorizedError extends Error {
  public constructor() {
    super("NEXT_UNAUTHORIZED");
  }
}

class ForbiddenError extends Error {
  public constructor() {
    super("NEXT_FORBIDDEN");
  }
}

const mockHeaders = mock(async () => new Headers({ "x-test": "1" }));
const mockUnauthorized = mock(() => {
  throw new UnauthorizedError();
});
const mockForbidden = mock(() => {
  throw new ForbiddenError();
});

mock.module("next/headers", () => ({
  headers: mockHeaders,
}));

mock.module("next/navigation", () => ({
  unauthorized: mockUnauthorized,
  forbidden: mockForbidden,
}));

const { auth, getAuthorizedSession, getAuthorizedAdminSessionNoThrow } =
  await import("@/lib/auth/auth");

type SessionReturn = NonNullable<
  Awaited<ReturnType<typeof auth.api.getSession>>
>;

function makeFakeSession(overrides?: {
  userId?: string;
  role?: string;
  twoFactorEnabled?: boolean;
  isRegistered?: boolean;
}): SessionReturn {
  return {
    user: {
      id: overrides?.userId ?? "user-1",
      email: "user@hackku.org",
      name: "Test User",
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      isRegistered: overrides?.isRegistered ?? true,
      role: overrides?.role ?? "hacker",
    },
    session: {
      id: "session-1",
      userId: overrides?.userId ?? "user-1",
      token: "token-1",
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      isRegistered: overrides?.isRegistered ?? true,
      role: overrides?.role ?? "hacker",
      twoFactorEnabled: overrides?.twoFactorEnabled ?? false,
    },
  } as unknown as SessionReturn;
}

describe("lib/auth/auth", () => {
  afterEach(() => {
    mock.restore();
    mockHeaders.mockClear();
    mockUnauthorized.mockClear();
    mockForbidden.mockClear();
  });

  describe("auth configuration", () => {
    test("configures appName, error URL, account linking, and omits dev-seed-login in test env", () => {
      expect(auth.options.appName).toBe("HackKU");
      expect(auth.options.onAPIError?.errorURL).toBe("/auth-error");
      expect(auth.options.account?.accountLinking?.enabled).toBe(true);
      expect(auth.options.account?.accountLinking?.trustedProviders).toEqual([
        "google",
        "github",
        "discord",
        "mymlh",
      ]);

      const pluginIds = (auth.options.plugins ?? []).map((p) => p.id);
      expect(pluginIds).not.toContain("dev-seed-login");
    });
  });

  describe("OAuth profile mappers", () => {
    test("google mapProfileToUser maps name, email, and prefillData", () => {
      const mapper = auth.options.socialProviders?.google?.mapProfileToUser;
      expect(mapper).toBeDefined();

      const result = mapper?.({
        name: "Ada Lovelace",
        email: "ada@example.com",
        given_name: "Ada",
        family_name: "Lovelace",
      } as never);

      expect(result).toEqual({
        name: "Ada Lovelace",
        email: "ada@example.com",
        prefillData: {
          firstName: "Ada",
          lastName: "Lovelace",
        },
      });
    });

    test("github mapProfileToUser splits names and generates placeholder email when missing", () => {
      const mapper = auth.options.socialProviders?.github?.mapProfileToUser;
      expect(mapper).toBeDefined();

      expect(
        mapper?.({
          id: 42,
          login: "octocat",
          name: "Grace Hopper",
          email: "grace@example.com",
        } as never),
      ).toEqual({
        name: "octocat",
        email: "grace@example.com",
        prefillData: {
          firstName: "Grace ",
          lastName: "Hopper",
        },
      });

      expect(
        mapper?.({
          id: 99,
          login: "mononym",
          name: "Cher",
          email: null,
        } as never),
      ).toEqual({
        name: "mononym",
        email: "99@placeholder.github.com",
        prefillData: {
          firstName: "Cher",
          lastName: "",
        },
      });

      expect(
        mapper?.({
          id: 7,
          login: "noname",
          name: null,
          email: null,
        } as never),
      ).toEqual({
        name: "noname",
        email: "7@placeholder.github.com",
        prefillData: {
          firstName: "",
          lastName: "",
        },
      });
    });

    test("discord mapProfileToUser maps username and placeholder email when missing", () => {
      const mapper = auth.options.socialProviders?.discord?.mapProfileToUser;
      expect(mapper).toBeDefined();

      expect(
        mapper?.({
          id: "123456",
          username: "jayhawk",
          email: "jayhawk@ku.edu",
        } as never),
      ).toEqual({
        name: "jayhawk",
        email: "jayhawk@ku.edu",
      });

      expect(
        mapper?.({
          id: "123456",
          username: "jayhawk",
          email: null,
        } as never),
      ).toEqual({
        name: "jayhawk",
        email: "123456@placeholder.discord.com",
      });
    });
  });

  describe("account.create.before database hook", () => {
    const beforeCreate = auth.options.databaseHooks?.account?.create?.before;

    test("allows linking when a user session is already active", async () => {
      expect(beforeCreate).toBeDefined();
      const countSpy = spyOn(db, "$count");

      const now = new Date();
      const account = {
        id: "acc-1",
        userId: "user-1",
        providerId: "github",
        accountId: "gh-1",
        createdAt: now,
        updatedAt: now,
      };
      const result = await beforeCreate?.(account, {
        context: { session: { userId: "user-1" } },
      } as never);

      expect(result).toEqual({ data: account });
      expect(countSpy).not.toHaveBeenCalled();
    });

    test("allows linking when signed out and user has zero existing accounts (orphaned user)", async () => {
      spyOn(db, "$count").mockResolvedValue(0);

      const now = new Date();
      const account = {
        id: "acc-2",
        userId: "orphan-1",
        providerId: "google",
        accountId: "g-1",
        createdAt: now,
        updatedAt: now,
      };
      const result = await beforeCreate?.(account, {
        context: { session: null },
      } as never);

      expect(result).toEqual({ data: account });
    });

    test("blocks implicit linking when signed out and user already has a linked account", async () => {
      spyOn(db, "$count").mockResolvedValue(1);

      const account = {
        userId: "user-1",
        providerId: "google",
        accountId: "g-1",
      };

      try {
        await beforeCreate?.(account as never, {
          context: { session: null },
        } as never);
        expect.unreachable("Expected APIError BAD_REQUEST");
      } catch (error) {
        expect(error).toBeInstanceOf(APIError);
        expect((error as APIError).status).toBe("BAD_REQUEST");
        expect((error as APIError).message).toContain("already linked");
      }
    });
  });

  describe("getAuthorizedSession", () => {
    test("calls unauthorized() when no session exists", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(null);

      await expect(getAuthorizedSession({})).rejects.toBeInstanceOf(
        UnauthorizedError,
      );
      expect(mockUnauthorized).toHaveBeenCalledTimes(1);
    });

    test("forwards skipCache to disableCookieCache", async () => {
      const fakeSession = makeFakeSession({ role: "hacker" });
      const getSessionSpy = spyOn(auth.api, "getSession").mockResolvedValue(
        fakeSession,
      );

      await getAuthorizedSession({ skipCache: true });
      expect(getSessionSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          query: { disableCookieCache: true },
        }),
      );

      await getAuthorizedSession({});
      expect(getSessionSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: { disableCookieCache: false },
        }),
      );
    });

    test("calls forbidden() for admin sessions without 2FA enabled", async () => {
      const adminNo2fa = makeFakeSession({
        role: "admin",
        twoFactorEnabled: false,
      });
      spyOn(auth.api, "getSession").mockResolvedValue(adminNo2fa);

      await expect(getAuthorizedSession({})).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(mockForbidden).toHaveBeenCalledTimes(1);
    });

    test("returns session without calling userHasPermission when resources are empty or omitted", async () => {
      const adminWith2fa = makeFakeSession({
        role: "admin",
        twoFactorEnabled: true,
      });
      spyOn(auth.api, "getSession").mockResolvedValue(adminWith2fa);
      const permSpy = spyOn(auth.api, "userHasPermission");

      expect(await getAuthorizedSession({})).toBe(adminWith2fa);
      expect(await getAuthorizedSession({}, {})).toBe(adminWith2fa);
      expect(permSpy).not.toHaveBeenCalled();
    });

    test("checks userHasPermission and returns session when allowed", async () => {
      const volunteer = makeFakeSession({
        userId: "vol-1",
        role: "volunteer",
      });
      spyOn(auth.api, "getSession").mockResolvedValue(volunteer);
      const permSpy = spyOn(auth.api, "userHasPermission").mockResolvedValue({
        error: null,
        success: true,
      });

      const result = await getAuthorizedSession(
        { skipCache: true },
        { checkins: ["perform"] },
      );

      expect(result).toBe(volunteer);
      expect(permSpy).toHaveBeenCalledWith({
        body: {
          userId: "vol-1",
          permissions: { checkins: ["perform"] },
        },
      });
    });

    test("calls forbidden() when userHasPermission returns success: false", async () => {
      const hacker = makeFakeSession({ userId: "h-1", role: "hacker" });
      spyOn(auth.api, "getSession").mockResolvedValue(hacker);
      spyOn(auth.api, "userHasPermission").mockResolvedValue({
        error: null,
        success: false,
      });

      await expect(
        getAuthorizedSession({}, { judging: ["manage"] }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(mockForbidden).toHaveBeenCalledTimes(1);
    });
  });

  describe("getAuthorizedAdminSessionNoThrow", () => {
    test("returns the session when authorized", async () => {
      const adminWith2fa = makeFakeSession({
        userId: "admin-1",
        role: "admin",
        twoFactorEnabled: true,
      });
      spyOn(auth.api, "getSession").mockResolvedValue(adminWith2fa);
      spyOn(auth.api, "userHasPermission").mockResolvedValue({
        error: null,
        success: true,
      });

      const result = await getAuthorizedAdminSessionNoThrow(
        { skipCache: true },
        { judging: ["manage"] },
      );
      expect(result).toBe(adminWith2fa);
    });

    test("returns null instead of throwing when unauthorized or forbidden", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(null);

      const unauthResult = await getAuthorizedAdminSessionNoThrow(
        {},
        { judging: ["manage"] },
      );
      expect(unauthResult).toBeNull();

      const adminNo2fa = makeFakeSession({
        role: "admin",
        twoFactorEnabled: false,
      });
      spyOn(auth.api, "getSession").mockResolvedValue(adminNo2fa);

      const forbiddenResult = await getAuthorizedAdminSessionNoThrow(
        {},
        { judging: ["manage"] },
      );
      expect(forbiddenResult).toBeNull();
    });
  });
});
