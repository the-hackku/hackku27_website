import { afterEach, describe, expect, mock, test } from "bun:test";
import { APIError } from "better-auth/api";
import { devSeedLogin } from "@/lib/auth/dev-seed-login";

const originalNodeEnv = process.env.NODE_ENV;

function setNodeEnv(value: string | undefined) {
  (process.env as Record<string, string | undefined>).NODE_ENV = value;
}

describe("lib/auth/dev-seed-login", () => {
  afterEach(() => {
    setNodeEnv(originalNodeEnv);
    mock.restore();
  });

  test("returns a Better Auth plugin with devSeedLogin POST endpoint", () => {
    const plugin = devSeedLogin();
    expect(plugin.id).toBe("dev-seed-login");
    expect(plugin.endpoints.devSeedLogin.path).toBe("/dev-seed-login");
    expect(plugin.endpoints.devSeedLogin.options.method).toBe("POST");
  });

  test("rejects with NOT_FOUND outside development environment", async () => {
    setNodeEnv("production");
    const plugin = devSeedLogin();

    const ctx = {
      body: { email: "admin@seed.hackku.org" },
      context: { internalAdapter: {} },
    };

    try {
      await plugin.endpoints.devSeedLogin(ctx as never);
      expect.unreachable("Expected NOT_FOUND error");
    } catch (error) {
      expect(error).toBeInstanceOf(APIError);
      expect((error as APIError).status).toBe("NOT_FOUND");
    }
  });

  test("rejects with BAD_REQUEST for non-@seed.hackku.org emails in development", async () => {
    setNodeEnv("development");
    const plugin = devSeedLogin();

    const ctx = {
      body: { email: "hacker@example.com" },
      context: { internalAdapter: {} },
    };

    try {
      await plugin.endpoints.devSeedLogin(ctx as never);
      expect.unreachable("Expected BAD_REQUEST error");
    } catch (error) {
      expect(error).toBeInstanceOf(APIError);
      expect((error as APIError).status).toBe("BAD_REQUEST");
      expect((error as APIError).message).toContain("@seed.hackku.org");
    }
  });

  test("auto-creates a new verified seed user when the seed user does not exist in the database", async () => {
    setNodeEnv("development");
    const plugin = devSeedLogin();

    const createdUser = {
      id: "seed-new-1",
      email: "missing@seed.hackku.org",
      name: "missing",
      emailVerified: true,
    };
    const fakeSession = {
      id: "sess-new",
      token: "session-token-new",
      userId: createdUser.id,
      expiresAt: new Date(Date.now() + 60_000),
    };

    const findUserByEmail = mock(async () => null);
    const createUser = mock(async () => createdUser);
    const createSession = mock(async () => fakeSession);
    const setNewSession = mock(() => {});

    const ctx = {
      body: { email: "Missing@Seed.HackKU.org" },
      context: {
        secret: "test-secret",
        sessionConfig: { expiresIn: 604800 },
        setNewSession,
        authCookies: {
          sessionToken: {
            name: "better-auth.session_token",
            attributes: { httpOnly: true, path: "/" },
          },
          sessionData: {
            name: "better-auth.session_data",
            attributes: { httpOnly: true, path: "/" },
          },
          dontRememberToken: {
            name: "better-auth.dont_remember",
            attributes: { httpOnly: true, path: "/" },
          },
        },
        options: {},
        internalAdapter: {
          findUserByEmail,
          createUser,
          createSession,
        },
      },
    };

    const result = await plugin.endpoints.devSeedLogin(ctx as never);

    expect(findUserByEmail).toHaveBeenCalledWith("missing@seed.hackku.org");
    expect(createUser).toHaveBeenCalledWith(
      {
        email: "missing@seed.hackku.org",
        emailVerified: true,
        name: "missing",
      },
      { method: "dev-seed-login" },
    );
    expect(createSession).toHaveBeenCalledWith(createdUser.id);
    expect(result as unknown).toEqual({
      token: fakeSession.token,
      user: createdUser,
    });
  });

  test("creates a session, sets cookie, and returns token + user for an existing seed user", async () => {
    setNodeEnv("development");
    const plugin = devSeedLogin();

    const fakeUser = {
      id: "seed-user-1",
      email: "judge@seed.hackku.org",
      name: "Seed Judge",
    };
    const fakeSession = {
      id: "sess-1",
      token: "session-token-123",
      userId: fakeUser.id,
      expiresAt: new Date(Date.now() + 60_000),
    };

    const findUserByEmail = mock(async () => ({ user: fakeUser }));
    const createSession = mock(async () => fakeSession);
    const setNewSession = mock(() => {});

    const ctx = {
      body: { email: "Judge@Seed.HackKU.org" },
      context: {
        secret: "test-secret",
        sessionConfig: { expiresIn: 604800 },
        setNewSession,
        authCookies: {
          sessionToken: {
            name: "better-auth.session_token",
            attributes: { httpOnly: true, path: "/" },
          },
          sessionData: {
            name: "better-auth.session_data",
            attributes: { httpOnly: true, path: "/" },
          },
          dontRememberToken: {
            name: "better-auth.dont_remember",
            attributes: { httpOnly: true, path: "/" },
          },
        },
        options: {},
        internalAdapter: {
          findUserByEmail,
          createSession,
        },
      },
    };

    const result = await plugin.endpoints.devSeedLogin(ctx as never);

    expect(findUserByEmail).toHaveBeenCalledWith("judge@seed.hackku.org");
    expect(createSession).toHaveBeenCalledWith(fakeUser.id);
    expect(setNewSession).toHaveBeenCalledWith({
      session: fakeSession,
      user: fakeUser,
    });
    expect(result as unknown).toEqual({
      token: fakeSession.token,
      user: fakeUser,
    });
  });
});
