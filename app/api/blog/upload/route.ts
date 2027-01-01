import { NextResponse } from "next/server";
import { getAuthorizedAdminSessionNoThrow } from "@/lib/auth/auth";
import { put } from "@/lib/storage";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const UNSAFE_FILENAME_REGEX = /[^a-zA-Z0-9._-]/g;

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
]);

const ALLOWED_AUDIO_TYPES = new Set([
  "audio/mpeg",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "audio/aac",
  "audio/flac",
]);

const SVG_SCRIPT_TAG_REGEX =
  /<script\b[^>]*>[\s\S]*?<\/script>|<script\b[^>]*\/?>/gi;
const SVG_FOREIGN_OBJECT_REGEX =
  /<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>|<foreignObject\b[^>]*\/?>/gi;
const SVG_EVENT_HANDLER_REGEX =
  /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const SVG_DANGEROUS_URI_REGEX =
  /\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi;

function sanitizeSvg(bytes: Uint8Array): Uint8Array {
  const raw = new TextDecoder("utf-8").decode(bytes);
  const cleaned = raw
    .replace(SVG_SCRIPT_TAG_REGEX, "")
    .replace(SVG_FOREIGN_OBJECT_REGEX, "")
    .replace(SVG_EVENT_HANDLER_REGEX, "")
    .replace(SVG_DANGEROUS_URI_REGEX, "");
  return new TextEncoder().encode(cleaned);
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (
      let result = await reader.read();
      !result.done;
      result = await reader.read()
    ) {
      const { value } = result;
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function POST(request: Request): Promise<NextResponse> {
  const session = await getAuthorizedAdminSessionNoThrow(
    { skipCache: true },
    {},
  );

  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [canCreate, canManage] = await Promise.all([
    getAuthorizedAdminSessionNoThrow(
      { skipCache: true },
      { blog_posts: ["create"] },
    ),
    getAuthorizedAdminSessionNoThrow(
      { skipCache: true },
      { blog_posts: ["manage"] },
    ),
  ]);
  if (!(canCreate || canManage)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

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

  const rawContentType =
    request.headers.get("content-type") || "application/octet-stream";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";

  if (
    !(
      ALLOWED_IMAGE_TYPES.has(contentType) ||
      ALLOWED_AUDIO_TYPES.has(contentType)
    )
  ) {
    return NextResponse.json(
      {
        error:
          "Unsupported file type. Only standard image and audio formats are allowed.",
      },
      { status: 415 },
    );
  }

  const fileBytes = await readStreamWithLimit(
    request.body as ReadableStream<Uint8Array>,
    MAX_UPLOAD_BYTES,
  );

  if (!fileBytes) {
    return NextResponse.json(
      { error: "File exceeds the 15MB upload limit" },
      { status: 413 },
    );
  }

  const uploadBytes =
    contentType === "image/svg+xml" ? sanitizeSvg(fileBytes) : fileBytes;

  const safeFilename =
    rawFilename.replace(UNSAFE_FILENAME_REGEX, "_").slice(0, 120) || "upload";

  try {
    const blob = await put(`blog/${safeFilename}`, Buffer.from(uploadBytes), {
      access: "public",
      addRandomSuffix: true,
      contentType,
    });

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
