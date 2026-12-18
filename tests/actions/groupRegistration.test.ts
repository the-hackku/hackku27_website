import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { db } from "@/lib/db";

const mockHeaders = mock(async () => new Headers({ "x-test": "1" }));
const mockCookiesMap = new Map<string, string>();
const mockCookies = mock(async () => ({
  get: (name: string) => {
    const value = mockCookiesMap.get(name);
    return value ? { name, value } : undefined;
  },
  delete: (name: string) => {
    mockCookiesMap.delete(name);
  },
}));
const mockUnauthorized = mock(() => {
  throw new Error("NEXT_UNAUTHORIZED");
});
const mockForbidden = mock(() => {
  throw new Error("NEXT_FORBIDDEN");
});
const mockRevalidatePath = mock((_path: string) => {});

mock.module("next/headers", () => ({
  headers: mockHeaders,
  cookies: mockCookies,
}));

mock.module("next/navigation", () => ({
  unauthorized: mockUnauthorized,
  forbidden: mockForbidden,
}));

mock.module("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
}));

const { auth } = await import("@/lib/auth/auth");
const { evaluateGroupJoin, getPublicGroupInfo } = await import(
  "@/app/actions/groupRegistration/join"
);
const { regenerateGroupJoinCode } = await import(
  "@/app/actions/groupRegistration/manage"
);
const { GROUP_NEW_USER_COOKIE } = await import("@/types/client-constants");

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
    session: {
      id: "session-1",
      userId: overrides?.userId ?? "user-1",
      token: "token-1",
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      isRegistered: overrides?.isRegistered ?? false,
      role: overrides?.role ?? "hacker",
      twoFactorEnabled: overrides?.twoFactorEnabled ?? false,
    },
  } as unknown as SessionReturn;
}

describe("app/actions/groupRegistration", () => {
  afterEach(() => {
    mock.restore();
    mockCookiesMap.clear();
    mockRevalidatePath.mockClear();
  });

  describe("getPublicGroupInfo", () => {
    it("returns only minimal public info and never leaks internal settings", async () => {
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "university-of-kansas-abc123",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requiredSignInProvider: "google",
          allowedEmailDomain: "ku.edu",
          prefilledQuestions: { currentSchool: "University of Kansas" },
          visitStartTime: "2099-04-10T14:00:00Z",
        },
      } as never);

      const info = await getPublicGroupInfo("university-of-kansas-abc123");
      expect(info).toEqual({
        exists: true,
        name: "University of Kansas",
        requiredSignInProvider: "google",
        isClosed: false,
        isFull: false,
      });
      expect("allowedEmailDomain" in info).toBe(false);
      expect("prefilledQuestions" in info).toBe(false);
    });

    it("returns isClosed: true when visitStartTime has passed", async () => {
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "Past Group",
        slug: "past-group-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "visiting",
          visitStartTime: "2020-01-01T00:00:00Z",
        },
      } as never);

      const info = await getPublicGroupInfo("past-group-123456");
      expect(info.isClosed).toBe(true);
    });

    it("excludes managers when checking headCount capacity", async () => {
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-cap",
        name: "University of Kansas Visiting",
        slug: "ku-visiting-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "visiting",
          headCount: 2,
        },
      } as never);
      // 1 student + 2 managers = still under cap of 2
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          where: async () => [
            { role: "org_member" },
            { role: "org_manager" },
            { role: "org_owner" },
          ],
        }),
      } as never);

      const notFull = await getPublicGroupInfo("ku-visiting-123456");
      expect(notFull.isFull).toBe(false);

      // 2 students + 1 manager = full
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          where: async () => [
            { role: "org_member" },
            { role: "org_member" },
            { role: "org_manager" },
          ],
        }),
      } as never);

      const full = await getPublicGroupInfo("ku-visiting-123456");
      expect(full.isFull).toBe(true);
    });
  });

  describe("evaluateGroupJoin", () => {
    it("returns full when student count has reached headCount", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "user-3" }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          headCount: 2,
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "user-3",
        email: "student@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [],
          }),
          where: async () => [{ role: "org_member" }, { role: "org_member" }],
        }),
      } as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation).toEqual({
        status: "full",
        groupName: "University of Kansas",
      });
    });

    it("returns wrong_domain when user email domain does not match", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "user-1" }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          allowedEmailDomain: "ku.edu",
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "user-1",
        email: "student@gmail.com",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [],
          }),
          where: async () => [],
        }),
      } as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation).toEqual({
        status: "wrong_domain",
        groupName: "University of Kansas",
        allowedEmailDomain: "ku.edu",
        userEmail: "student@gmail.com",
      });
    });

    it("returns ready_implicit_join when custom new-user cookie matches userId and joinCode", async () => {
      mockCookiesMap.set(GROUP_NEW_USER_COOKIE, "user-new:ku-123456");
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "user-new" }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "user-new",
        email: "new@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [],
          }),
          where: async () => [],
        }),
      } as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation).toEqual({
        status: "ready_implicit_join",
        groupName: "University of Kansas",
        registrationType: "participating",
      });
    });

    it("returns ready_consent_overwrite listing exact prefilled fields for registered hacker", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "hacker-1", isRegistered: true }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          prefilledQuestions: {
            currentSchool: "University of Kansas",
            tShirtSize: "L",
          },
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-1",
        role: "hacker",
        tShirtSize: "M",
        dietaryRestrictions: null,
        specialAccommodations: null,
        roleInfo: { currentSchool: "Other University" },
      } as never);
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "hacker-1",
        email: "hacker@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [],
          }),
          where: async () => [],
        }),
      } as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation.status).toBe("ready_consent_overwrite");
      if (evaluation.status === "ready_consent_overwrite") {
        expect(evaluation.overwrittenFields).toEqual([
          {
            field: "currentSchool",
            label: "Current School",
            currentValue: "Other University",
            newValue: "University of Kansas",
          },
          {
            field: "tShirtSize",
            label: "T-Shirt Size",
            currentValue: "M",
            newValue: "L",
          },
        ]);
      }
    });

    it("blocks already-registered hacker visiting a visiting group", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "hacker-1", isRegistered: true }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-2",
        name: "University of Kansas Visiting",
        slug: "ku-visit-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "visiting",
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-1",
        role: "hacker",
        tShirtSize: "M",
        dietaryRestrictions: null,
        specialAccommodations: null,
        roleInfo: {},
      } as never);
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "hacker-1",
        email: "hacker@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [],
          }),
          where: async () => [],
        }),
      } as never);

      const evaluation = await evaluateGroupJoin("ku-visit-123456");
      expect(evaluation).toEqual({
        status: "conflict_hacker_to_visiting",
        groupName: "University of Kansas Visiting",
      });
    });
  });

  describe("regenerateGroupJoinCode", () => {
    it("rejects non-manager student attempting to regenerate join code", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "student-1", role: "hacker" }),
      );
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        role: "org_member",
      } as never);

      await expect(regenerateGroupJoinCode("org-1")).rejects.toThrow(
        "NEXT_FORBIDDEN",
      );
    });
  });
});
