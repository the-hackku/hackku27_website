"use client";

import type { CodeDrawingType } from "@platejs/code-drawing";
import { renderCodeDrawing } from "@platejs/code-drawing";
import Image from "next/image";
import { useEffect, useState } from "react";

interface DiagramRendererProps {
  code: string;
  drawingType: CodeDrawingType;
}

export function DiagramRenderer({ code, drawingType }: DiagramRendererProps) {
  const [imageUrl, setImageUrl] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!code.trim()) {
      return;
    }

    renderCodeDrawing(drawingType, code)
      .then((url) => {
        if (!cancelled) {
          setImageUrl(url);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Failed to render diagram",
          );
          setImageUrl("");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, drawingType]);

  if (!code.trim()) {
    return null;
  }

  if (error) {
    return (
      <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-destructive text-sm">
        Failed to render {drawingType} diagram: {error}
      </div>
    );
  }

  if (!imageUrl) {
    return (
      <div className="flex min-h-32 items-center justify-center text-muted-foreground text-sm">
        Rendering {drawingType} diagram...
      </div>
    );
  }

  return (
    <Image
      src={imageUrl}
      alt={`${drawingType} diagram`}
      width={800}
      height={600}
      unoptimized
      className="mx-auto h-auto max-h-[600px] w-auto max-w-full object-contain"
    />
  );
}
