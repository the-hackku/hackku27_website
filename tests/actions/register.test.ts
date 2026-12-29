import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";
import {
  registrationInfo as registrationInfoTable,
  user as userTable,
} from "@/db/schema";
import { db } from "@/lib/db";
import type {
  JudgeRegistrationData,
  MentorRegistrationData,
  ParticipantRegistrationData,
} from "@/types/schemas/participantForm";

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
const mockRevalidatePath = mock((_path: string) => {});

mock.module("next/headers", () => ({
  headers: mockHeaders,
  cookies: mock(async () => ({
    get: () => undefined,
    delete: () => {},
  })),
}));

mock.module("next/navigation", () => ({
  unauthorized: mockUnauthorized,
  forbidden: mockForbidden,
}));

mock.module("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
}));

const { auth } = await import("@/lib/auth/auth");
const turnstile = await import("@/lib/turnstile");
const { deleteRegistration, registerUser, updateRegistration } = await import(
  "@/app/actions/register"
);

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
      isRegistered: overrides?.isRegistered ?? false,
      role: overrides?.role ?? "hacker",
    },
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

function makeValidBaseData(
  overrides?: Partial<MentorRegistrationData>,
): MentorRegistrationData {
  return {
    firstName: "Ada",
    lastName: "Lovelace",
    resumeUrl:
      "https://store123.public.blob.vercel-storage.com/resumes/ada-resume.pdf",
    tShirtSize: "M",
    dietaryRestrictions: "Vegetarian",
    specialAccommodations: "None",
    agreeHackKUCode: true,
    agreeMLHCode: true,
    photoWaiver: true,
    ...overrides,
  };
}

function makeValidHackerData(
  overrides?: Partial<ParticipantRegistrationData>,
): ParticipantRegistrationData {
  return {
    ...makeValidBaseData(),
    phoneNumber: "+17855551234",
    age: 20,
    genderIdentity: "Female",
    race: ["White"],
    hispanicOrLatino: "No",
    countryOfResidence: "US",
    currentSchool: "University of Kansas",
    levelOfStudy: "Undergraduate",
    major: ["Computer Science"],
    minor: ["Mathematics"],
    previousHackathons: 2,
    shareWithMLH: true,
    receiveEmails: true,
    shareEmailWithSponsors: false,
    ...overrides,
  };
}

interface MockTxSpies {
  executeCalls: number;
  insertedTables: unknown[];
  insertedValues: Record<string, unknown>[];
  updatedTables: unknown[];
  updatedValues: Record<string, unknown>[];
  deletedTables: unknown[];
  whereCalls: unknown[];
}

function setupTransactionMock(): MockTxSpies {
  const spies: MockTxSpies = {
    executeCalls: 0,
    insertedTables: [],
    insertedValues: [],
    updatedTables: [],
    updatedValues: [],
    deletedTables: [],
    whereCalls: [],
  };

  spyOn(db, "transaction").mockImplementation(async (callback) => {
    const fakeTx = {
      execute: async () => {
        spies.executeCalls++;
      },
      query: {
        registrationInfo: {
          findFirst: (...args: unknown[]) =>
            (db.query.registrationInfo.findFirst as (...a: unknown[]) => unknown)(
              ...args,
            ),
        },
      },
      select: (...args: unknown[]) =>
        (db.select as (...a: unknown[]) => unknown)(...args),
      insert: (table: unknown) => {
        spies.insertedTables.push(table);
        return {
          values: async (vals: Record<string, unknown>) => {
            spies.insertedValues.push(vals);
          },
        };
      },
      update: (table: unknown) => {
        spies.updatedTables.push(table);
        return {
          set: (vals: Record<string, unknown>) => {
            spies.updatedValues.push(vals);
            return {
              where: async (cond: unknown) => {
                spies.whereCalls.push(cond);
              },
            };
          },
        };
      },
      delete: (table: unknown) => {
        spies.deletedTables.push(table);
        return {
          where: async (cond: unknown) => {
            spies.whereCalls.push(cond);
          },
        };
      },
    };
    return await callback(fakeTx as never);
  });

  return spies;
}

describe("app/actions/register > registerUser", () => {
  beforeEach(() => {
    // Default: Turnstile passes and user is not in any group registration
    spyOn(turnstile, "verifyTurnstileToken").mockResolvedValue({
      success: true,
    });
    spyOn(db, "select").mockReturnValue({
      from: () => ({
        innerJoin: () => ({
          where: async () => [],
        }),
      }),
    } as never);
  });

  afterEach(() => {
    mock.restore();
    mockHeaders.mockClear();
    mockUnauthorized.mockClear();
    mockForbidden.mockClear();
    mockRevalidatePath.mockClear();
  });

  describe("role authorization", () => {
    it.each(["volunteer", "admin", "bronze_sponsor", "HACKER", "unknown"])(
      "rejects unsupported role %s without touching the database",
      async (badRole) => {
        spyOn(auth.api, "getSession").mockResolvedValue(
          makeFakeSession({
            role: badRole === "admin" ? "admin" : badRole,
            twoFactorEnabled: true,
          }),
        );
        const findFirstSpy = spyOn(db.query.registrationInfo, "findFirst");
        const txSpy = spyOn(db, "transaction");

        const result = await registerUser(
          makeValidHackerData(),
          undefined,
          badRole as never,
        );

        expect(result).toEqual({
          success: false,
          error: `Role "${badRole}" is not eligible for registration.`,
        });
        expect(findFirstSpy).not.toHaveBeenCalled();
        expect(txSpy).not.toHaveBeenCalled();
      },
    );

    it("rejects when the user does not hold the role they are registering for", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      const findFirstSpy = spyOn(db.query.registrationInfo, "findFirst");
      const txSpy = spyOn(db, "transaction");

      const result = await registerUser(makeValidBaseData(), undefined, "judge");

      expect(result).toEqual({
        success: false,
        error:
          'You do not hold the "judge" role required for this registration.',
      });
      expect(findFirstSpy).not.toHaveBeenCalled();
      expect(txSpy).not.toHaveBeenCalled();
    });

    it("rejects a mentor attempting default hacker registration", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "mentor", isRegistered: false }),
      );

      const result = await registerUser(makeValidHackerData());

      expect(result).toEqual({
        success: false,
        error:
          'You do not hold the "hacker" role required for this registration.',
      });
    });
  });

  describe("duplicate and edit rejection", () => {
    it("rejects when session.session.isRegistered is already true", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: true }),
      );
      const findFirstSpy = spyOn(db.query.registrationInfo, "findFirst");
      const txSpy = spyOn(db, "transaction");

      const result = await registerUser(makeValidHackerData());

      expect(result).toEqual({
        success: false,
        error: "User is already registered.",
      });
      expect(findFirstSpy).not.toHaveBeenCalled();
      expect(txSpy).not.toHaveBeenCalled();
    });

    it("rejects when a RegistrationInfo record already exists in the DB", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "existing-reg-1",
      } as never);
      const txSpies = setupTransactionMock();

      const result = await registerUser(makeValidHackerData());

      expect(result).toEqual({
        success: false,
        error: "User is already registered.",
      });
      expect(txSpies.executeCalls).toBe(1);
      expect(txSpies.insertedTables).toHaveLength(0);
    });

    it("rejects non-hacker/non-visitor staff roles attempting visitor registration", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          role: "admin",
          twoFactorEnabled: true,
          isRegistered: false,
        }),
      );
      const txSpy = spyOn(db, "transaction");

      const result = await registerUser(
        {
          firstName: "Grace",
          lastName: "Hopper",
          agreeHackKUCode: true,
          agreeMLHCode: true,
          photoWaiver: true,
        },
        undefined,
        "visitor",
      );

      expect(result).toEqual({
        success: false,
        error:
          'Accounts with role "admin" are not eligible for visitor registration.',
      });
      expect(txSpy).not.toHaveBeenCalled();
    });

    it("handles Postgres 23505 unique constraint errors cleanly as already registered", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      const pgUniqueError = Object.assign(new Error("duplicate key"), {
        code: "23505",
      });
      spyOn(db, "transaction").mockRejectedValue(pgUniqueError);

      const result = await registerUser(makeValidHackerData());
      expect(result).toEqual({
        success: false,
        error: "User is already registered.",
      });
      expect(mockRevalidatePath).not.toHaveBeenCalled();
    });
  });

  describe("schema validation", () => {
    it("returns structured fieldErrors for invalid hacker fields", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({
          firstName: "A",
          phoneNumber: "not-a-phone",
          currentSchool: "KU",
          previousHackathons: -1,
          agreeHackKUCode: false,
        }),
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toBe("First name must be at least 2 characters.");
        expect(result.fieldErrors?.firstName).toBeDefined();
        expect(result.fieldErrors?.phoneNumber).toBeDefined();
        expect(result.fieldErrors?.currentSchool).toBeDefined();
        expect(result.fieldErrors?.previousHackathons).toBeDefined();
        expect(result.fieldErrors?.agreeHackKUCode).toBeDefined();
      }
      expect(txSpies.insertedTables).toHaveLength(0);
    });

    it("enforces high school chaperone superRefine validation", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({ levelOfStudy: "High School" }),
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.fieldErrors?.chaperoneFirstName).toBeDefined();
        expect(result.fieldErrors?.chaperoneLastName).toBeDefined();
        expect(result.fieldErrors?.chaperoneEmail).toBeDefined();
        expect(result.fieldErrors?.chaperonePhoneNumber).toBeDefined();
      }
    });

    it("enforces otherSchool superRefine validation when currentSchool is Other", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({ currentSchool: "Other", otherSchool: "   " }),
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.fieldErrors?.otherSchool).toEqual([
          "Please specify your school.",
        ]);
      }
    });

    it("rejects an invalid or untrusted resumeUrl passed via parameter", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      setupTransactionMock();

      const invalidResult = await registerUser(
        makeValidHackerData({ resumeUrl: undefined }),
        "not-a-valid-url",
      );
      expect(invalidResult.success).toBe(false);
      if (!invalidResult.success) {
        expect(invalidResult.fieldErrors?.resumeUrl).toBeDefined();
      }

      const untrustedHostResult = await registerUser(
        makeValidHackerData({ resumeUrl: undefined }),
        "https://evil.example.com/resume.pdf",
      );
      expect(untrustedHostResult.success).toBe(false);
      if (!untrustedHostResult.success) {
        expect(untrustedHostResult.fieldErrors?.resumeUrl).toBeDefined();
      }
    });

    it("validates base fields for mentor and judge roles", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "mentor", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      setupTransactionMock();

      const result = await registerUser(
        makeValidBaseData({ photoWaiver: false }),
        undefined,
        "mentor",
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.fieldErrors?.photoWaiver).toEqual([
          "You must agree to the photo waiver.",
        ]);
      }
    });
  });

  describe("happy paths and persistence", () => {
    it("registers a hacker (default role), splits shared columns and roleInfo, and sets isRegistered", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "hacker-42",
          role: "hacker",
          isRegistered: false,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const result = await registerUser(makeValidHackerData());

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedTables).toEqual([registrationInfoTable]);
      expect(txSpies.insertedValues).toHaveLength(1);

      const inserted = txSpies.insertedValues[0];
      expect(inserted).toMatchObject({
        userId: "hacker-42",
        role: "hacker",
        firstName: "Ada",
        lastName: "Lovelace",
        resumeUrl:
          "https://store123.public.blob.vercel-storage.com/resumes/ada-resume.pdf",
        tShirtSize: "M",
        dietaryRestrictions: "Vegetarian",
        specialAccommodations: "None",
        agreeHackKUCode: true,
        agreeMLHCode: true,
        photoWaiver: true,
      });

      // Shared columns must not leak into roleInfo; hacker-only fields must live in roleInfo
      const roleInfo = inserted?.roleInfo as Record<string, unknown>;
      expect(roleInfo.firstName).toBeUndefined();
      expect(roleInfo.tShirtSize).toBeUndefined();
      expect(roleInfo).toMatchObject({
        phoneNumber: "+17855551234",
        age: 20,
        genderIdentity: "Female",
        race: ["White"],
        hispanicOrLatino: "No",
        countryOfResidence: "US",
        currentSchool: "University of Kansas",
        levelOfStudy: "Undergraduate",
        major: ["Computer Science"],
        minor: ["Mathematics"],
        previousHackathons: 2,
        shareWithMLH: true,
        receiveEmails: true,
        shareEmailWithSponsors: false,
      });

      // User update must set isRegistered
      expect(txSpies.updatedValues).toEqual([{ isRegistered: true }]);
      expect(mockRevalidatePath).toHaveBeenCalledWith("/register");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/profile");
    });

    it("registers a high school hacker with valid chaperone fields", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "hs-1", role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({
          age: 16,
          levelOfStudy: "High School",
          chaperoneFirstName: "Grace",
          chaperoneLastName: "Hopper",
          chaperoneEmail: "grace@example.com",
          chaperonePhoneNumber: "+17855559999",
        }),
      );

      expect(result).toEqual({ success: true });
      const roleInfo = txSpies.insertedValues[0]?.roleInfo as Record<
        string,
        unknown
      >;
      expect(roleInfo.chaperoneFirstName).toBe("Grace");
      expect(roleInfo.chaperoneEmail).toBe("grace@example.com");
    });

    it("prefers the resumeUrl argument over data.resumeUrl and normalizes empty optional strings to null", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({
          resumeUrl:
            "https://store123.public.blob.vercel-storage.com/resumes/old.pdf",
          dietaryRestrictions: undefined,
          specialAccommodations: undefined,
        }),
        "https://store123.public.blob.vercel-storage.com/resumes/new.pdf",
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedValues[0]).toMatchObject({
        resumeUrl:
          "https://store123.public.blob.vercel-storage.com/resumes/new.pdf",
        dietaryRestrictions: null,
        specialAccommodations: null,
      });
    });

    it("stores null resumeUrl when both resumeUrl arg and data.resumeUrl are empty or undefined", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({ resumeUrl: undefined }),
        "",
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedValues[0]?.resumeUrl).toBeNull();
    });

    it("registers a mentor with roleInfo: {}", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "mentor-7",
          role: "mentor",
          isRegistered: false,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        makeValidBaseData(),
        undefined,
        "mentor",
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedValues[0]).toMatchObject({
        userId: "mentor-7",
        role: "mentor",
        firstName: "Ada",
        lastName: "Lovelace",
        tShirtSize: "M",
        roleInfo: {},
      });
      expect(txSpies.updatedValues).toEqual([{ isRegistered: true }]);
    });

    it("registers a judge with roleInfo: {}", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "judge-9",
          role: "judge",
          isRegistered: false,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      const txSpies = setupTransactionMock();

      const judgeData: JudgeRegistrationData = makeValidBaseData({
        tShirtSize: "XL",
      });
      const result = await registerUser(judgeData, undefined, "judge");

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedValues[0]).toMatchObject({
        userId: "judge-9",
        role: "judge",
        tShirtSize: "XL",
        roleInfo: {},
      });
      expect(txSpies.updatedValues).toEqual([{ isRegistered: true }]);
    });
  });

  describe("database error handling", () => {
    it("propagates transaction errors and does not revalidate paths", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db, "transaction").mockRejectedValue(
        new Error("unique_violation: RegistrationInfo_userId_key"),
      );

      await expect(registerUser(makeValidHackerData())).rejects.toThrow(
        "unique_violation: RegistrationInfo_userId_key",
      );
      expect(mockRevalidatePath).not.toHaveBeenCalled();
    });
  });

  describe("group registration integration", () => {
    it("registers a visitor in a visiting group and assigns the visitor global role", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "visitor-1", role: "hacker" }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [
              {
                memberId: "mem-1",
                memberRole: "org_member",
                organizationId: "org-visiting",
                name: "University of Kansas Visiting",
                slug: "university-of-kansas-abc123",
                metadata: {
                  type: "group_registration",
                  registrationType: "visiting",
                },
              },
            ],
          }),
        }),
      } as never);
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        {
          firstName: "Grace",
          lastName: "Hopper",
          agreeHackKUCode: true,
          agreeMLHCode: true,
          photoWaiver: true,
        },
        undefined,
        "visitor",
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedTables).toEqual([registrationInfoTable]);
      expect(txSpies.insertedValues[0]).toMatchObject({
        userId: "visitor-1",
        role: "visitor",
        firstName: "Grace",
        lastName: "Hopper",
        tShirtSize: null,
        resumeUrl: null,
        agreeHackKUCode: true,
        agreeMLHCode: true,
        photoWaiver: true,
        roleInfo: {},
      });
      expect(txSpies.updatedTables).toEqual([userTable]);
      expect(txSpies.updatedValues[0]).toEqual({
        isRegistered: true,
        role: "visitor",
      });
    });

    it("rejects visitor registration when user is not in a visiting group", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "user-no-group", role: "hacker" }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      setupTransactionMock();

      const result = await registerUser(
        {
          firstName: "Grace",
          lastName: "Hopper",
          agreeHackKUCode: true,
          agreeMLHCode: true,
          photoWaiver: true,
        },
        undefined,
        "visitor",
      );

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("visiting group");
      }
    });

    it("resolves locked currentSchool='Other' with otherSchool and applies High School chaperone defaults", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "group-hs-1", role: "hacker" }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [
              {
                memberId: "mem-hs",
                memberRole: "org_member",
                organizationId: "org-hs",
                name: "Lawrence High School",
                slug: "lhs-abc123",
                metadata: {
                  type: "group_registration",
                  registrationType: "participating",
                  prefilledQuestions: {
                    currentSchool: "Other",
                    otherSchool: "Lawrence Free State High School",
                    levelOfStudy: "High School",
                  },
                },
              },
            ],
          }),
        }),
      } as never);
      const txSpies = setupTransactionMock();

      const result = await registerUser(
        makeValidHackerData({
          currentSchool: "Tampered",
          levelOfStudy: "Undergraduate",
        }),
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedValues[0]).toMatchObject({
        roleInfo: expect.objectContaining({
          currentSchool: "Lawrence Free State High School",
          levelOfStudy: "High School",
          chaperoneFirstName: "Lawrence High School",
          chaperoneLastName: "Group Chaperone",
          chaperonePhoneNumber: "+10000000000",
          chaperoneEmail: "chaperone@group.hackku.org",
        }),
      });
    });

    it("enforces locked prefilledQuestions server-side for participating group members", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "group-hacker-1", role: "hacker" }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [
              {
                memberId: "mem-2",
                memberRole: "org_member",
                organizationId: "org-part",
                name: "University of Kansas Participating",
                slug: "ku-part-xyz789",
                metadata: {
                  type: "group_registration",
                  registrationType: "participating",
                  prefilledQuestions: {
                    currentSchool: "University of Kansas",
                    levelOfStudy: "High School",
                    chaperoneFirstName: "Pat",
                    chaperoneLastName: "Teacher",
                    chaperoneEmail: "pat@ku.edu",
                    chaperonePhoneNumber: "+17855550199",
                  },
                },
              },
            ],
          }),
        }),
      } as never);
      const txSpies = setupTransactionMock();

      // Client tries to submit tampered school & levelOfStudy
      const result = await registerUser(
        makeValidHackerData({
          currentSchool: "Tampered School",
          levelOfStudy: "Undergraduate",
        }),
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.insertedValues[0]).toMatchObject({
        roleInfo: expect.objectContaining({
          currentSchool: "University of Kansas",
          levelOfStudy: "High School",
          chaperoneEmail: "pat@ku.edu",
        }),
      });
    });
  });

  describe("updateRegistration", () => {
    it("rejects when user has no existing registration record", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "user-1", role: "hacker" }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue(
        undefined,
      );
      setupTransactionMock();

      const result = await updateRegistration(makeValidHackerData());
      expect(result).toEqual({
        success: false,
        error: "No existing registration found to update.",
      });
    });

    it("rejects when session role does not match existing registration role", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ userId: "user-1", role: "judge", isRegistered: true }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-1",
        role: "hacker",
        resumeUrl: null,
      } as never);
      setupTransactionMock();

      const result = await updateRegistration(makeValidHackerData());
      expect(result).toEqual({
        success: false,
        error:
          "Your account role does not match your existing registration role.",
      });
    });

    it("updates unlocked fields while enforcing locked prefilledQuestions and allows clearing resumeUrl", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "group-hacker-1",
          role: "hacker",
          isRegistered: true,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-1",
        role: "hacker",
        resumeUrl:
          "https://store123.public.blob.vercel-storage.com/resumes/old.pdf",
      } as never);
      spyOn(db, "select").mockReturnValue({
        from: () => ({
          innerJoin: () => ({
            where: async () => [
              {
                memberId: "mem-1",
                memberRole: "org_member",
                organizationId: "org-part",
                name: "University of Kansas Participating",
                slug: "ku-part-123456",
                metadata: {
                  type: "group_registration",
                  registrationType: "participating",
                  prefilledQuestions: {
                    currentSchool: "University of Kansas",
                    levelOfStudy: "Undergraduate",
                  },
                },
              },
            ],
          }),
        }),
      } as never);
      const txSpies = setupTransactionMock();

      const result = await updateRegistration(
        makeValidHackerData({
          dietaryRestrictions: "Gluten-free",
          currentSchool: "Tampered School",
          levelOfStudy: "Graduate",
          resumeUrl: undefined,
        }),
        null,
      );

      expect(result).toEqual({ success: true });
      expect(txSpies.updatedValues[0]).toMatchObject({
        dietaryRestrictions: "Gluten-free",
        resumeUrl: null,
        roleInfo: expect.objectContaining({
          currentSchool: "University of Kansas",
          levelOfStudy: "Undergraduate",
        }),
      });
      expect(mockRevalidatePath).toHaveBeenCalledWith("/register");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/profile");
    });
  });

  describe("deleteRegistration", () => {
    it("deletes hacker registration and resets isRegistered to false", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "hacker-1",
          role: "hacker",
          isRegistered: true,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-1",
        role: "hacker",
      } as never);
      const txSpies = setupTransactionMock();

      const result = await deleteRegistration();
      expect(result).toEqual({ success: true });
      expect(txSpies.executeCalls).toBe(1);
      expect(txSpies.deletedTables).toEqual([registrationInfoTable]);
      expect(txSpies.updatedTables).toEqual([userTable]);
      expect(txSpies.updatedValues).toEqual([{ isRegistered: false }]);
      expect(mockRevalidatePath).toHaveBeenCalledWith("/register");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/profile");
    });

    it("deletes visitor registration, resets role to hacker, and removes visiting group membership", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "visitor-1",
          role: "visitor",
          isRegistered: true,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-v1",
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
                name: "KU Visiting",
                slug: "ku-visit-123456",
                metadata: {
                  type: "group_registration",
                  registrationType: "visiting",
                },
              },
            ],
          }),
        }),
      } as never);
      const txSpies = setupTransactionMock();

      const result = await deleteRegistration();
      expect(result).toEqual({ success: true });
      expect(txSpies.deletedTables).toHaveLength(2);
      expect(txSpies.updatedValues).toEqual([
        { isRegistered: false, role: "hacker" },
      ]);
    });

    it("rejects deleteRegistration when session role mismatches registration role", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({
          userId: "user-1",
          role: "mentor",
          isRegistered: true,
        }),
      );
      spyOn(db.query.registrationInfo, "findFirst").mockResolvedValue({
        id: "reg-1",
        role: "hacker",
      } as never);
      const txSpies = setupTransactionMock();

      const result = await deleteRegistration();
      expect(result).toEqual({
        success: false,
        error:
          "Your account role does not match your existing registration role.",
      });
      expect(txSpies.deletedTables).toHaveLength(0);
    });
  });

  describe("Turnstile verification", () => {
    it("rejects registerUser before touching the database when Turnstile verification fails", async () => {
      spyOn(auth.api, "getSession").mockResolvedValue(
        makeFakeSession({ role: "hacker", isRegistered: false }),
      );
      spyOn(turnstile, "verifyTurnstileToken").mockResolvedValue({
        success: false,
        error: "Bot verification failed. Please refresh and try again.",
      });
      const findFirstSpy = spyOn(db.query.registrationInfo, "findFirst");
      const txSpy = spyOn(db, "transaction");

      const result = await registerUser(
        makeValidHackerData(),
        undefined,
        "hacker",
        "invalid-token",
      );

      expect(result).toEqual({
        success: false,
        error: "Bot verification failed. Please refresh and try again.",
      });
      expect(findFirstSpy).not.toHaveBeenCalled();
      expect(txSpy).not.toHaveBeenCalled();
    });
  });
});
