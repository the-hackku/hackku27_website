import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { put } from "@/lib/storage";

export async function POST(request: Request): Promise<NextResponse> {
  const t = await getTranslations("uploads");
  const { searchParams } = new URL(request.url);
  const filename = searchParams.get("filename");

  // Ensure filename is provided
  if (!filename) {
    return NextResponse.json(
      { error: t("errors.filenameRequired") },
      { status: 400 },
    );
  }

  // Ensure request body is not null
  if (!request.body) {
    return NextResponse.json(
      { error: t("errors.fileDataRequired") },
      { status: 400 },
    );
  }

  try {
    // Upload the blob
    const blob = await put(
      filename,
      request.body as ReadableStream<Uint8Array>,
      {
        access: "public",
      },
    );

    return NextResponse.json(blob);
  } catch (error) {
    console.error("Upload failed:", error);
    return NextResponse.json(
      { error: t("errors.uploadFailed") },
      { status: 500 },
    );
  }
}
