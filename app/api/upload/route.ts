import { put } from "@vercel/blob";
import { NextResponse } from "next/server";
import { formatBytes } from "@/lib/pdf/pdfUtils";
import { PDF_MAX_UNOPTIMIZED_BYTES } from "@/types/client-constants";

const MULTIPART_HEADER_OVERHEAD_BYTES = 16 * 1024;

function tooLargeResponse() {
  return NextResponse.json(
    {
      error: `File exceeds the maximum allowed size of ${formatBytes(PDF_MAX_UNOPTIMIZED_BYTES)}.`,
    },
    { status: 413 },
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const filename = searchParams.get("filename");

  // Ensure filename is provided
  if (!filename) {
    return NextResponse.json(
      { error: "Filename is required" },
      { status: 400 },
    );
  }

  // Ensure request body is not null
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

  try {
    let uploadPayload: File | ArrayBuffer;

    if (contentType.includes("multipart/form-data")) {
      if (
        Number.isFinite(contentLength) &&
        contentLength >
          PDF_MAX_UNOPTIMIZED_BYTES + MULTIPART_HEADER_OVERHEAD_BYTES
      ) {
        return tooLargeResponse();
      }

      const formData = await request.formData();
      const uploadedFile = formData.get("file");

      if (!(uploadedFile instanceof File) || uploadedFile.size === 0) {
        return NextResponse.json(
          { error: "File data is required" },
          { status: 400 },
        );
      }

      if (uploadedFile.size > PDF_MAX_UNOPTIMIZED_BYTES) {
        return tooLargeResponse();
      }

      uploadPayload = uploadedFile;
    } else {
      if (
        Number.isFinite(contentLength) &&
        contentLength > PDF_MAX_UNOPTIMIZED_BYTES
      ) {
        return tooLargeResponse();
      }

      const bytes = await request.arrayBuffer();
      if (bytes.byteLength === 0) {
        return NextResponse.json(
          { error: "File data is required" },
          { status: 400 },
        );
      }

      if (bytes.byteLength > PDF_MAX_UNOPTIMIZED_BYTES) {
        return tooLargeResponse();
      }

      uploadPayload = bytes;
    }

    // Upload the blob
    const blob = await put(filename, uploadPayload, {
      access: "public",
    });

    return NextResponse.json(blob);
  } catch (error) {
    console.error("Upload failed:", error);
    return NextResponse.json({ error: "File upload failed" }, { status: 500 });
  }
}
