"use client";

import type { CodeDrawingType } from "@platejs/code-drawing";
import { renderCodeDrawing } from "@platejs/code-drawing";
import { AlertCircleIcon } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";

interface DiagramRendererProps {
  code: string;
  drawingType: CodeDrawingType;
}

export function DiagramRenderer({ code, drawingType }: DiagramRendererProps) {
  const [imageUrl, setImageUrl] = useState<string>("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    if (!code.trim() || drawingType !== "Mermaid") {
      return;
    }

    renderCodeDrawing("Mermaid", code)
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

  if (drawingType !== "Mermaid") {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon />
        <AlertTitle>Unsupported diagram type</AlertTitle>
        <AlertDescription>
          Only Mermaid diagrams are supported.
        </AlertDescription>
      </Alert>
    );
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon />
        <AlertTitle>Failed to render {drawingType} diagram</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }

  if (!imageUrl) {
    return (
      <div className="flex min-h-32 items-center justify-center gap-2 text-muted-foreground text-sm">
        <Spinner />
        <span>Rendering {drawingType} diagram...</span>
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
