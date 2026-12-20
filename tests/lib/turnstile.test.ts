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
  TURNSTILE_ACTIONS,
  TURNSTILE_SITEVERIFY_URL,
  verifyTurnstileToken,
} from "@/lib/turnstile";
import { TURNSTILE_TEST_SECRET } from "@/types/turnstile";

describe("lib/turnstile", () => {
  const originalSecret = process.env.TURNSTILE_SECRET;
  const originalHostnames = process.env.TURNSTILE_HOSTNAMES;

  beforeEach(() => {
    process.env.TURNSTILE_SECRET = "test-secret";
    process.env.TURNSTILE_HOSTNAMES = "localhost,127.0.0.1,hackku.org";
  });

  afterEach(() => {
    mock.restore();
    if (originalSecret === undefined) {
      Reflect.deleteProperty(process.env, "TURNSTILE_SECRET");
    } else {
      process.env.TURNSTILE_SECRET = originalSecret;
    }
    if (originalHostnames === undefined) {
      Reflect.deleteProperty(process.env, "TURNSTILE_HOSTNAMES");
    } else {
      process.env.TURNSTILE_HOSTNAMES = originalHostnames;
    }
  });

  it("rejects missing, empty, or oversized tokens without calling siteverify", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");

    expect(
      await verifyTurnstileToken({
        token: undefined,
        expectedAction: TURNSTILE_ACTIONS.registerParticipant,
      }),
    ).toEqual({
      success: false,
      error: "Bot verification failed. Please refresh and try again.",
    });

    expect(
      await verifyTurnstileToken({
        token: "",
        expectedAction: TURNSTILE_ACTIONS.registerParticipant,
      }),
    ).toEqual({
      success: false,
      error: "Bot verification failed. Please refresh and try again.",
    });

    expect(
      await verifyTurnstileToken({
        token: "a".repeat(2049),
        expectedAction: TURNSTILE_ACTIONS.registerParticipant,
      }),
    ).toEqual({
      success: false,
      error: "Bot verification failed. Please refresh and try again.",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects when TURNSTILE_SECRET or TURNSTILE_HOSTNAMES is missing", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");

    Reflect.deleteProperty(process.env, "TURNSTILE_SECRET");
    expect(
      await verifyTurnstileToken({
        token: "valid-token",
        expectedAction: TURNSTILE_ACTIONS.registerParticipant,
      }),
    ).toEqual({
      success: false,
      error: "Bot verification failed. Please refresh and try again.",
    });

    process.env.TURNSTILE_SECRET = "test-secret";
    process.env.TURNSTILE_HOSTNAMES = "  ";
    expect(
      await verifyTurnstileToken({
        token: "valid-token",
        expectedAction: TURNSTILE_ACTIONS.registerParticipant,
      }),
    ).toEqual({
      success: false,
      error: "Bot verification failed. Please refresh and try again.",
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("accepts a valid token with matching action and allowed hostname", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          action: TURNSTILE_ACTIONS.registerParticipant,
          hostname: "hackku.org",
        }),
        { status: 200 },
      ),
    );

    const result = await verifyTurnstileToken({
      token: "fresh-real-token",
      expectedAction: TURNSTILE_ACTIONS.registerParticipant,
    });

    expect(result).toEqual({ success: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TURNSTILE_SITEVERIFY_URL);
    expect(init.method).toBe("POST");
    const params = init.body as URLSearchParams;
    expect(params.get("secret")).toBe("test-secret");
    expect(params.get("response")).toBe("fresh-real-token");
  });

  it("rejects when siteverify returns success: false (e.g. replayed or invalid token)", async () => {
    spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          "error-codes": ["timeout-or-duplicate"],
        }),
        { status: 200 },
      ),
    );

    const result = await verifyTurnstileToken({
      token: "replayed-token",
      expectedAction: TURNSTILE_ACTIONS.groupJoin,
    });
    expect(result.success).toBe(false);
  });

  it("rejects when returned action or hostname does not match expected values", async () => {
    spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          action: TURNSTILE_ACTIONS.groupJoin,
          hostname: "hackku.org",
        }),
        { status: 200 },
      ),
    );

    const wrongAction = await verifyTurnstileToken({
      token: "token-1",
      expectedAction: TURNSTILE_ACTIONS.registerParticipant,
    });
    expect(wrongAction.success).toBe(false);

    spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          action: TURNSTILE_ACTIONS.registerParticipant,
          hostname: "evil.example.com",
        }),
        { status: 200 },
      ),
    );

    const wrongHostname = await verifyTurnstileToken({
      token: "token-2",
      expectedAction: TURNSTILE_ACTIONS.registerParticipant,
    });
    expect(wrongHostname.success).toBe(false);
  });

  it("rejects cleanly on non-OK HTTP status or network error", async () => {
    spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("upstream error", { status: 502 }),
    );
    expect(
      (
        await verifyTurnstileToken({
          token: "token-1",
          expectedAction: TURNSTILE_ACTIONS.registerVisitor,
        })
      ).success,
    ).toBe(false);

    spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("timeout"));
    expect(
      (
        await verifyTurnstileToken({
          token: "token-2",
          expectedAction: TURNSTILE_ACTIONS.registerVisitor,
        })
      ).success,
    ).toBe(false);
  });

  it("accepts Cloudflare dummy siteverify response when using the test secret outside production", async () => {
    process.env.TURNSTILE_SECRET = TURNSTILE_TEST_SECRET;
    spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          action: "",
          hostname: "example.com",
        }),
        { status: 200 },
      ),
    );

    const result = await verifyTurnstileToken({
      token: "XXXX.DUMMY.TOKEN.XXXX",
      expectedAction: TURNSTILE_ACTIONS.registerParticipant,
    });
    expect(result).toEqual({ success: true });
  });
});
