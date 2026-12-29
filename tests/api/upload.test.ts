import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { PDF_MAX_UNOPTIMIZED_BYTES } from "@/types/client-constants";

const mockPut = mock(
  async (
    pathname: string,
    _body: unknown,
    _options: Record<string, unknown>,
  ) => ({
    url: `https://store123.public.blob.vercel-storage.com/${pathname}`,
    downloadUrl: `https://store123.public.blob.vercel-storage.com/${pathname}?download=1`,
    pathname,
  }),
);

mock.module("@vercel/blob", () => ({
  put: mockPut,
}));

const { auth } = await import("@/lib/auth/auth");
const { POST } = await import("@/app/api/upload/route");

function makeSession() {
  return {
    session: {
      id: "sess-1",
      userId: "user-1",
      role: "hacker",
      isRegistered: false,
      twoFactorEnabled: false,
    },
    user: { id: "user-1", email: "user@ku.edu" },
  };
}

describe("POST /api/upload", () => {
  afterEach(() => {
    mock.restore();
    mockPut.mockClear();
  });

  it("returns 401 when unauthenticated", async () => {
    spyOn(auth.api, "getSession").mockResolvedValue(null);

    const req = new Request(
      "http://localhost:3000/api/upload?filename=resume.pdf",
      {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: new TextEncoder().encode("%PDF-1.7\n"),
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("rejects unknown upload purposes with 400", async () => {
    spyOn(auth.api, "getSession").mockResolvedValue(makeSession() as never);

    const req = new Request(
      "http://localhost:3000/api/upload?filename=resume.pdf&purpose=evil",
      {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: new TextEncoder().encode("%PDF-1.7\n"),
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("rejects files with spoofed .pdf extension and non-PDF magic bytes", async () => {
    spyOn(auth.api, "getSession").mockResolvedValue(makeSession() as never);

    const req = new Request(
      "http://localhost:3000/api/upload?filename=fake.pdf",
      {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: new TextEncoder().encode("<html><script>alert(1)</script></html>"),
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("rejects oversized chunked uploads even without Content-Length", async () => {
    spyOn(auth.api, "getSession").mockResolvedValue(makeSession() as never);

    const oversized = new Uint8Array(PDF_MAX_UNOPTIMIZED_BYTES + 1024);
    oversized.set([0x25, 0x50, 0x44, 0x46, 0x2d], 0); // %PDF-

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversized);
        controller.close();
      },
    });

    const req = new Request(
      "http://localhost:3000/api/upload?filename=huge.pdf",
      {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: stream,
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("uploads valid authenticated PDF under resumes/ prefix with sanitized filename", async () => {
    spyOn(auth.api, "getSession").mockResolvedValue(makeSession() as never);

    const req = new Request(
      "http://localhost:3000/api/upload?filename=../../my%20resume.pdf",
      {
        method: "POST",
        headers: { "content-type": "application/pdf" },
        body: new TextEncoder().encode("%PDF-1.7\n%valid\n"),
      },
    );

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mockPut).toHaveBeenCalledTimes(1);
    const [pathname] = mockPut.mock.calls[0] ?? [];
    expect(pathname).toBe("resumes/my_resume.pdf");
  });
});
