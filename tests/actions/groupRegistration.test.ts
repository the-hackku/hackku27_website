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
const {
  evaluateGroupJoin,
  getPublicGroupInfo,
  joinGroupRegistration,
  requestGroupApproval,
} = await import("@/app/actions/groupRegistration/join");
const turnstile = await import("@/lib/turnstile");
const { getGroupProjectorStats, regenerateGroupJoinCode } = await import(
  "@/app/actions/groupRegistration/manage"
);
const {
  bulkApproveGroupJoinRequests,
  bulkRemoveGroupMembers,
  rejectGroupJoinRequest,
  unblockGroupUser,
} = await import("@/app/actions/groupRegistration/members");
const { GROUP_NEW_USER_COOKIE } = await import("@/types/client-constants");

function makeSelectQueryMock(options?: {
  innerJoinRows?: unknown[];
  whereRows?: unknown[];
  limitRows?: unknown[];
  orderLimitRows?: unknown[];
}) {
  const whereResult = Promise.resolve(options?.whereRows ?? []) as Promise<
    unknown[]
  > & {
    limit: () => Promise<unknown[]>;
    orderBy: () => { limit: () => Promise<unknown[]> };
  };
  whereResult.limit = async () => options?.limitRows ?? [];
  whereResult.orderBy = () => ({
    limit: async () => options?.orderLimitRows ?? [],
  });
  return {
    from: () => ({
      innerJoin: () => ({
        where: async () => options?.innerJoinRows ?? [],
      }),
      where: () => whereResult,
    }),
  };
}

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
      expect("headCount" in info).toBe(false);
      expect("memberCount" in info).toBe(false);
      expect("visitStartTime" in info).toBe(false);
    });

    it("includes allowedEmailDomain when requiredSignInProvider is email", async () => {
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-email",
        name: "University of Kansas",
        slug: "ku-email-abc123",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requiredSignInProvider: "email",
          allowedEmailDomain: "ku.edu",
        },
      } as never);

      const info = await getPublicGroupInfo("ku-email-abc123");
      expect(info).toEqual({
        exists: true,
        name: "University of Kansas",
        requiredSignInProvider: "email",
        allowedEmailDomain: "ku.edu",
        isClosed: false,
        isFull: false,
      });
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
        groupDetails: {
          headCount: 2,
          memberCount: 2,
          requireApproval: false,
        },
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
        groupDetails: {
          memberCount: 0,
          requireApproval: false,
        },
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
      spyOn(db, "select").mockReturnValue(makeSelectQueryMock() as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation).toEqual({
        status: "ready_implicit_join",
        groupName: "University of Kansas",
        registrationType: "participating",
        groupDetails: {
          memberCount: 0,
          requireApproval: false,
        },
      });
    });

    it("returns already_manager when an org_manager visits their own group join link", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "mgr-1", role: "hacker" }),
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
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        id: "mem-mgr",
        role: "org_manager",
      } as never);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "mgr-1",
        email: "teacher@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue(makeSelectQueryMock() as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation).toEqual({
        status: "already_manager",
        groupName: "University of Kansas",
        groupDetails: {
          memberCount: 0,
          requireApproval: false,
        },
      });
    });

    it("blocks non-hacker/non-visitor staff roles even when not yet registered", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "judge-1", role: "judge" }),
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
        id: "judge-1",
        email: "judge@ku.edu",
        emailVerified: true,
        role: "judge",
      } as never);
      spyOn(db, "select").mockReturnValue(makeSelectQueryMock() as never);

      const evaluation = await evaluateGroupJoin("ku-123456");
      expect(evaluation).toEqual({
        status: "conflict_incompatible_role",
        groupName: "University of Kansas",
        currentRole: "judge",
        groupDetails: {
          memberCount: 0,
          requireApproval: false,
        },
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
            levelOfStudy: "Undergraduate",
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
        roleInfo: {
          currentSchool: "Other University",
          levelOfStudy: "High School",
        },
      } as never);
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "hacker-1",
        email: "hacker@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);
      spyOn(db, "select").mockReturnValue(makeSelectQueryMock() as never);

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
            field: "levelOfStudy",
            label: "Level of Study",
            currentValue: "High School",
            newValue: "Undergraduate",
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
      spyOn(db, "select").mockReturnValue(makeSelectQueryMock() as never);

      const evaluation = await evaluateGroupJoin("ku-visit-123456");
      expect(evaluation).toEqual({
        status: "conflict_hacker_to_visiting",
        groupName: "University of Kansas Visiting",
        groupDetails: {
          memberCount: 0,
          requireApproval: false,
        },
      });
    });

    it("blocks already-registered visitor visiting a participating group and includes currentGroupName", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "visitor-1",
          role: "visitor",
          isRegistered: true,
        }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-part",
        name: "University of Kansas Participating",
        slug: "ku-part-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-v1",
        role: "visitor",
        tShirtSize: null,
        dietaryRestrictions: null,
        specialAccommodations: null,
        roleInfo: {},
      } as never);
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "visitor-1",
        email: "visitor@ku.edu",
        emailVerified: true,
        role: "visitor",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [
              {
                memberId: "mem-v1",
                memberRole: "org_member",
                organizationId: "org-visit",
                name: "University of Kansas Visiting",
                slug: "ku-visit-123456",
                metadata: {
                  type: "group_registration",
                  registrationType: "visiting",
                },
              },
            ],
          }),
          where: async () => [],
        }),
      } as never);

      const evaluation = await evaluateGroupJoin("ku-part-123456");
      expect(evaluation).toEqual({
        status: "conflict_visitor_to_participating",
        groupName: "University of Kansas Participating",
        currentGroupName: "University of Kansas Visiting",
        groupDetails: {
          memberCount: 0,
          requireApproval: false,
        },
      });
    });

    it("returns approval_required, approval_pending, and allows join once invitation is approved (pending)", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "student-approval", role: "hacker" }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-approval",
        name: "University of Kansas Approved",
        slug: "ku-approval-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requireApproval: true,
        },
      } as never);
      spyOn(db.query.member, "findFirst").mockResolvedValue(undefined);
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "student-approval",
        email: "student@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);

      // 1. No invitation yet -> approval_required
      spyOn(db, "select").mockReturnValue(makeSelectQueryMock() as never);

      expect(await evaluateGroupJoin("ku-approval-123456")).toEqual({
        status: "approval_required",
        groupName: "University of Kansas Approved",
        registrationType: "participating",
        groupDetails: {
          memberCount: 0,
          requireApproval: true,
        },
      });

      // 2. Request submitted -> approval_pending
      spyOn(db, "select").mockReturnValue(
        makeSelectQueryMock({
          orderLimitRows: [
            {
              id: "inv-1",
              status: "approval_requested",
              blocked: false,
              expiresAt: new Date(Date.now() + 60_000),
            },
          ],
        }) as never,
      );

      expect(await evaluateGroupJoin("ku-approval-123456")).toEqual({
        status: "approval_pending",
        groupName: "University of Kansas Approved",
        groupDetails: {
          memberCount: 0,
          requireApproval: true,
        },
      });

      // 3. Manager approved (Better Auth status: "pending") -> ready_consent_new
      spyOn(db, "select").mockReturnValue(
        makeSelectQueryMock({
          orderLimitRows: [
            {
              id: "inv-1",
              status: "pending",
              blocked: false,
              expiresAt: new Date(Date.now() + 60_000),
            },
          ],
        }) as never,
      );

      expect(await evaluateGroupJoin("ku-approval-123456")).toEqual({
        status: "ready_consent_new",
        groupName: "University of Kansas Approved",
        registrationType: "participating",
        groupDetails: {
          memberCount: 0,
          requireApproval: true,
        },
      });

      // 4. Blocked user -> approval_blocked
      spyOn(db, "select").mockReturnValue(
        makeSelectQueryMock({
          limitRows: [{ id: "inv-blocked" }],
        }) as never,
      );

      expect(await evaluateGroupJoin("ku-approval-123456")).toEqual({
        status: "approval_blocked",
        groupName: "University of Kansas Approved",
        groupDetails: {
          memberCount: 0,
          requireApproval: true,
        },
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

  describe("getGroupProjectorStats", () => {
    it("rejects non-manager student", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "student-1", role: "hacker" }),
      );
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        role: "org_member",
      } as never);

      await expect(getGroupProjectorStats("org-1")).rejects.toThrow(
        "NEXT_FORBIDDEN",
      );
    });

    it("excludes managers from joined/completed counts and includes pending approval count", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "mgr-1", role: "hacker" }),
      );
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        role: "org_manager",
      } as never);
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          headCount: 20,
          requireApproval: true,
        },
      } as never);

      let selectCall = 0;
      spyOn(db, "select").mockImplementation(() => {
        selectCall++;
        if (selectCall === 1) {
          return {
            from: () => ({
              innerJoin: () => ({
                where: async () => [
                  { orgRole: "org_manager", isRegistered: true },
                  { orgRole: "org_member", isRegistered: true },
                  { orgRole: "org_member", isRegistered: false },
                ],
              }),
            }),
          } as never;
        }
        return {
          from: () => ({
            where: async () => [{ id: "inv-1" }, { id: "inv-2" }],
          }),
        } as never;
      });

      const result = await getGroupProjectorStats("org-1");
      expect(result).toEqual({
        success: true,
        data: {
          joinedCount: 2,
          headCount: 20,
          completedCount: 1,
          pendingApprovalCount: 2,
          requireApproval: true,
        },
      });
    });
  });

  describe("bulk member and approval actions", () => {
    it("bulkApproveGroupJoinRequests approves matching requests in a transaction and logs audit event", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "mgr-1", role: "hacker" }),
      );
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        role: "org_manager",
      } as never);
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requireApproval: true,
        },
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          where: async () => [
            {
              id: "inv-1",
              email: "a@ku.edu",
              status: "approval_requested",
            },
            {
              id: "inv-2",
              email: "b@ku.edu",
              status: "approval_requested",
            },
          ],
        }),
      } as never);

      const updatedPayloads: unknown[] = [];
      const insertedAuditEvents: unknown[] = [];
      spyOn(db, "transaction").mockImplementation(async (callback) => {
        const fakeTx = {
          execute: async () => {},
          update: () => ({
            set: (payload: unknown) => {
              updatedPayloads.push(payload);
              return { where: async () => {} };
            },
          }),
          insert: () => ({
            values: async (val: unknown) => {
              insertedAuditEvents.push(val);
            },
          }),
        };
        return callback(fakeTx as never);
      });

      const result = await bulkApproveGroupJoinRequests("org-1", [
        "inv-1",
        "inv-2",
      ]);
      expect(result).toEqual({ success: true, data: { count: 2 } });
      expect(updatedPayloads).toHaveLength(1);
      expect((updatedPayloads[0] as { status: string }).status).toBe("pending");
      expect(insertedAuditEvents).toHaveLength(1);
      expect((insertedAuditEvents[0] as { action: string }).action).toBe(
        "approval_granted_bulk",
      );
    });

    it("bulkRemoveGroupMembers ignores managers and resets visitor registrations on visiting groups", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "mgr-1", role: "hacker" }),
      );
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        role: "org_manager",
      } as never);
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-visit",
        name: "KU Visiting",
        slug: "ku-visit-123456",
        metadata: {
          type: "group_registration",
          registrationType: "visiting",
        },
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          where: async () => [
            { id: "mem-mgr", userId: "mgr-1", role: "org_manager" },
            { id: "mem-1", userId: "student-1", role: "org_member" },
            { id: "mem-2", userId: "student-2", role: "org_member" },
          ],
        }),
      } as never);

      let deleteCalls = 0;
      const userUpdates: unknown[] = [];
      spyOn(db, "transaction").mockImplementation(async (callback) => {
        const fakeTx = {
          execute: async () => {},
          select: () => ({
            from: () => ({
              where: async () => [
                { id: "reg-1", userId: "student-1" },
                { id: "reg-2", userId: "student-2" },
              ],
            }),
          }),
          delete: () => ({
            where: async () => {
              deleteCalls++;
            },
          }),
          update: () => ({
            set: (payload: unknown) => {
              userUpdates.push(payload);
              return { where: async () => {} };
            },
          }),
          insert: () => ({
            values: async () => {},
          }),
        };
        return callback(fakeTx as never);
      });

      const result = await bulkRemoveGroupMembers("org-visit", [
        "mem-mgr",
        "mem-1",
        "mem-2",
      ]);
      expect(result).toEqual({ success: true, data: { count: 2 } });
      // 1 delete on memberTable + 1 delete on registrationInfoTable for visitors
      expect(deleteCalls).toBe(2);
      expect(userUpdates).toEqual([{ isRegistered: false, role: "hacker" }]);
    });
  });

  describe("Turnstile verification gating & implicit join hardening", () => {
    it("blocks explicit joinGroupRegistration and requestGroupApproval when Turnstile fails", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "student-1", role: "hacker" }),
      );
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requireApproval: true,
        },
      } as never);
      spyOn(turnstile, "verifyTurnstileToken").mockResolvedValue({
        success: false,
        error: "Bot verification failed. Please refresh and try again.",
      });
      const txSpy = spyOn(db, "transaction");

      const joinResult = await joinGroupRegistration("ku-123456", {
        acceptedConsent: true,
        turnstileToken: "bad-token",
      });
      expect(joinResult).toEqual({
        success: false,
        error: "Bot verification failed. Please refresh and try again.",
      });

      const approvalResult = await requestGroupApproval(
        "ku-123456",
        "bad-token",
      );
      expect(approvalResult).toEqual({
        success: false,
        error: "Bot verification failed. Please refresh and try again.",
      });

      expect(txSpy).not.toHaveBeenCalled();
    });

    it("rejects client-supplied implicit: true without matching httpOnly GROUP_NEW_USER_COOKIE", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "student-1", role: "hacker" }),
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
      const txSpy = spyOn(db, "transaction");

      const result = await joinGroupRegistration("ku-123456", {
        implicit: true,
      });
      expect(result).toEqual({
        success: false,
        error:
          "You must confirm consent before joining this group registration.",
      });
      expect(txSpy).not.toHaveBeenCalled();
    });
  });

  describe("approval request deduplication & blocklist", () => {
    it("returns an error when requesting approval with an existing pending request or when blocked", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "student-1", role: "hacker" }),
      );
      spyOn(turnstile, "verifyTurnstileToken").mockResolvedValue({
        success: true,
      });
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        createdAt: new Date(),
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requireApproval: true,
        },
      } as never);
      spyOn(db.query.user, "findFirst").mockResolvedValue({
        id: "student-1",
        email: "student@ku.edu",
        emailVerified: true,
        role: "hacker",
      } as never);

      // Existing pending approval_requested -> error
      spyOn(db, "select").mockReturnValue(
        makeSelectQueryMock({
          limitRows: [],
          orderLimitRows: [
            {
              id: "inv-1",
              status: "approval_requested",
              blocked: false,
              expiresAt: new Date(Date.now() + 60_000),
            },
          ],
        }) as never,
      );
      const dupResult = await requestGroupApproval("ku-123456", "valid-token");
      expect(dupResult).toEqual({
        success: false,
        error: "You already have a pending approval request for this group.",
      });

      // Blocked user -> error
      spyOn(db, "select").mockReturnValue(
        makeSelectQueryMock({
          limitRows: [{ id: "inv-blocked" }],
        }) as never,
      );
      const blockedResult = await requestGroupApproval(
        "ku-123456",
        "valid-token",
      );
      expect(blockedResult).toEqual({
        success: false,
        error: "You have been blocked from joining this group registration.",
      });
    });

    it("rejectGroupJoinRequest with block: true sets blocked flag and unblockGroupUser clears it", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "mgr-1", role: "hacker" }),
      );
      spyOn(db.query.member, "findFirst").mockResolvedValue({
        role: "org_manager",
      } as never);
      spyOn(db.query.organization, "findFirst").mockResolvedValue({
        id: "org-1",
        name: "University of Kansas",
        slug: "ku-123456",
        metadata: {
          type: "group_registration",
          registrationType: "participating",
          requireApproval: true,
        },
      } as never);
      spyOn(db.query.invitation, "findFirst").mockResolvedValue({
        id: "inv-1",
        email: "spam@ku.edu",
        status: "approval_requested",
        blocked: true,
      } as never);

      const updates: unknown[] = [];
      spyOn(db, "transaction").mockImplementation(async (callback) => {
        const fakeTx = {
          execute: async () => {},
          update: () => ({
            set: (vals: unknown) => {
              updates.push(vals);
              return { where: async () => {} };
            },
          }),
          insert: () => ({
            values: async () => {},
          }),
        };
        return callback(fakeTx as never);
      });

      const blockRes = await rejectGroupJoinRequest("org-1", "inv-1", {
        block: true,
      });
      expect(blockRes).toEqual({ success: true });
      expect(updates[0]).toEqual({ status: "rejected", blocked: true });

      const unblockRes = await unblockGroupUser("org-1", "inv-1");
      expect(unblockRes).toEqual({ success: true });
      expect(updates[1]).toEqual({ blocked: false });
    });
  });
});
