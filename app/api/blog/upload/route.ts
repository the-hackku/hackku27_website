import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { put } from "@/lib/storage";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const UNSAFE_FILENAME_REGEX = /[^a-zA-Z0-9._-]/g;

export async function POST(request: Request): Promise<NextResponse> {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });

  await hasPermissions(session, { blog_posts: ["manage"] });

  const { searchParams } = new URL(request.url);
  const rawFilename = searchParams.get("filename")?.trim();

  if (!rawFilename) {
    return NextResponse.json(
      { error: "Filename is required" },
      { status: 400 },
    );
  }

  if (!request.body) {
    return NextResponse.json(
      { error: "File data is required" },
      { status: 400 },
    );
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isNaN(contentLength) && contentLength > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "File exceeds the 15MB upload limit" },
        { status: 413 },
      );
    }
  }

  const safeFilename =
    rawFilename.replace(UNSAFE_FILENAME_REGEX, "_").slice(0, 120) || "upload";

  const contentType =
    request.headers.get("content-type") || "application/octet-stream";

  if (!(contentType.startsWith("image/") || contentType.startsWith("audio/"))) {
    return NextResponse.json(
      {
        error:
          "Only image and audio uploads are supported. Use a URL for videos and files.",
      },
      { status: 415 },
    );
  }

  try {
    const blob = await put(
      `blog/${safeFilename}`,
      request.body as ReadableStream<Uint8Array>,
      {
        access: "public",
        addRandomSuffix: true,
        contentType,
      },
    );

    return NextResponse.json({
      key: blob.pathname,
      name: rawFilename,
      pathname: blob.pathname,
      type: blob.contentType,
      url: blob.url,
    });
  } catch (error) {
    console.error("Blog media upload failed:", error);
    return NextResponse.json({ error: "File upload failed" }, { status: 500 });
  }
}
