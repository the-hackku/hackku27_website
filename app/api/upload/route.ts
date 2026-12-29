import { put } from "@vercel/blob";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import {
  formatBytes,
  hasPdfMagicHeader,
  PDF_FILE_EXTENSION,
  PDF_MIME_TYPE,
} from "@/lib/pdf/pdfUtils";
import { PDF_MAX_UNOPTIMIZED_BYTES } from "@/types/client-constants";

const MULTIPART_HEADER_OVERHEAD_BYTES = 16 * 1024;
const UNSAFE_FILENAME_CHARS_REGEX = /[^a-zA-Z0-9._-]+/g;
const PATH_SEPARATOR_REGEX = /[/\\]/;
const LEADING_DOTS_REGEX = /^\.+/;

interface UploadPurposeConfigInternal {
  allowedMimeTypes: readonly string[];
  allowedExtensions: readonly string[];
  maxBytes: number;
  blobPrefix: string;
  validateMagicBytes(bytes: Uint8Array): boolean;
}

const UPLOAD_PURPOSES_REGISTRY = {
  resume: {
    allowedMimeTypes: [PDF_MIME_TYPE],
    allowedExtensions: [PDF_FILE_EXTENSION],
    maxBytes: PDF_MAX_UNOPTIMIZED_BYTES,
    blobPrefix: "resumes/",
    validateMagicBytes: hasPdfMagicHeader,
  },
} as const satisfies Record<string, UploadPurposeConfigInternal>;

type UploadPurposeKey = keyof typeof UPLOAD_PURPOSES_REGISTRY;

function isUploadPurpose(value: string): value is UploadPurposeKey {
  return Object.hasOwn(UPLOAD_PURPOSES_REGISTRY, value);
}

function tooLargeResponse(maxBytes: number) {
  return NextResponse.json(
    {
      error: `File exceeds the maximum allowed size of ${formatBytes(maxBytes)}.`,
    },
    { status: 413 },
  );
}

class PayloadTooLargeError extends Error {
  public constructor() {
    super("Payload exceeds maximum allowed size");
  }
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    let finished = false;
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeError();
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

function sanitizeFilename(
  rawName: string,
  allowedExtensions: readonly string[],
): string | null {
  const baseName = rawName.split(PATH_SEPARATOR_REGEX).pop()?.trim() ?? "";
  if (!baseName) {
    return null;
  }
  const cleaned = baseName
    .replace(UNSAFE_FILENAME_CHARS_REGEX, "_")
    .replace(LEADING_DOTS_REGEX, "");
  if (!cleaned) {
    return null;
  }
  const lower = cleaned.toLowerCase();
  const hasAllowedExt = allowedExtensions.some((ext) => lower.endsWith(ext));
  if (!hasAllowedExt) {
    return null;
  }
  return cleaned.slice(0, 128);
}

export type UploadPurposeConfig = UploadPurposeConfigInternal;
export type UploadPurpose = UploadPurposeKey;
export const UPLOAD_PURPOSES = UPLOAD_PURPOSES_REGISTRY;

export async function POST(request: Request): Promise<NextResponse> {
  const session = await auth.api.getSession({
    headers: request.headers,
  });
  if (!session?.session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const queryFilename = searchParams.get("filename");
  const queryPurpose = searchParams.get("purpose");

  if (!request.body) {
    return NextResponse.json(
      { error: "File data is required" },
      { status: 400 },
    );
  }

  const contentType = request.headers.get("content-type") ?? "";
  const contentLengthHeader = request.headers.get("content-length");
  const contentLength = contentLengthHeader
    ? Number.parseInt(contentLengthHeader, 10)
    : Number.NaN;

  // Validate query-provided purpose early (before reading body).
  if (queryPurpose !== null && !isUploadPurpose(queryPurpose)) {
    return NextResponse.json(
      { error: `Unsupported upload purpose "${queryPurpose}".` },
      { status: 400 },
    );
  }

  const defaultPurpose: UploadPurposeKey = (queryPurpose ??
    "resume") as UploadPurposeKey;
  const initialConfig = UPLOAD_PURPOSES_REGISTRY[defaultPurpose];

  try {
    let rawBytes: Uint8Array;
    let resolvedPurpose: UploadPurposeKey = defaultPurpose;
    let resolvedFilename = queryFilename;
    let reportedMimeType: string | null = null;

    if (contentType.includes("multipart/form-data")) {
      const maxMultipartBytes =
        initialConfig.maxBytes + MULTIPART_HEADER_OVERHEAD_BYTES;
      if (Number.isFinite(contentLength) && contentLength > maxMultipartBytes) {
        return tooLargeResponse(initialConfig.maxBytes);
      }

      // Guard against missing Content-Length (chunked uploads) by streaming with a hard cap.
      const boundedBody = await readStreamWithLimit(
        request.body,
        maxMultipartBytes,
      );
      const boundedRequest = new Request(request.url, {
        method: request.method,
        headers: { "content-type": contentType },
        body: new Uint8Array(boundedBody),
      });

      const formData = await boundedRequest.formData();
      const formPurpose = formData.get("purpose");
      if (typeof formPurpose === "string" && formPurpose.trim() !== "") {
        if (!isUploadPurpose(formPurpose)) {
          return NextResponse.json(
            { error: `Unsupported upload purpose "${formPurpose}".` },
            { status: 400 },
          );
        }
        resolvedPurpose = formPurpose;
      }

      const uploadedFile = formData.get("file");
      if (!(uploadedFile instanceof File) || uploadedFile.size === 0) {
        return NextResponse.json(
          { error: "File data is required" },
          { status: 400 },
        );
      }

      const purposeConfig = UPLOAD_PURPOSES_REGISTRY[resolvedPurpose];
      if (uploadedFile.size > purposeConfig.maxBytes) {
        return tooLargeResponse(purposeConfig.maxBytes);
      }

      resolvedFilename = resolvedFilename || uploadedFile.name;
      reportedMimeType = uploadedFile.type || null;
      rawBytes = await readStreamWithLimit(
        uploadedFile.stream(),
        purposeConfig.maxBytes,
      );
    } else {
      if (
        Number.isFinite(contentLength) &&
        contentLength > initialConfig.maxBytes
      ) {
        return tooLargeResponse(initialConfig.maxBytes);
      }

      rawBytes = await readStreamWithLimit(
        request.body,
        initialConfig.maxBytes,
      );
      if (rawBytes.byteLength === 0) {
        return NextResponse.json(
          { error: "File data is required" },
          { status: 400 },
        );
      }
      reportedMimeType = contentType.split(";")[0]?.trim() || null;
    }

    const purposeConfig = UPLOAD_PURPOSES_REGISTRY[resolvedPurpose];

    if (!resolvedFilename) {
      return NextResponse.json(
        { error: "Filename is required" },
        { status: 400 },
      );
    }

    const sanitized = sanitizeFilename(
      resolvedFilename,
      purposeConfig.allowedExtensions,
    );
    if (!sanitized) {
      return NextResponse.json(
        {
          error: `Invalid filename. Allowed extensions: ${purposeConfig.allowedExtensions.join(", ")}.`,
        },
        { status: 400 },
      );
    }

    if (
      reportedMimeType &&
      reportedMimeType !== "application/octet-stream" &&
      !purposeConfig.allowedMimeTypes.includes(reportedMimeType as never)
    ) {
      return NextResponse.json(
        {
          error: `Unsupported file type "${reportedMimeType}".`,
        },
        { status: 400 },
      );
    }

    if (!purposeConfig.validateMagicBytes(rawBytes)) {
      return NextResponse.json(
        {
          error: "File contents do not match the expected file format.",
        },
        { status: 400 },
      );
    }

    const blobPathname = `${purposeConfig.blobPrefix}${sanitized}`;
    const blob = await put(blobPathname, Buffer.from(rawBytes), {
      access: "public",
      contentType: purposeConfig.allowedMimeTypes[0],
    });

    return NextResponse.json(blob);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return tooLargeResponse(initialConfig.maxBytes);
    }
    console.error("Upload failed:", error);
    return NextResponse.json({ error: "File upload failed" }, { status: 500 });
  }
}
