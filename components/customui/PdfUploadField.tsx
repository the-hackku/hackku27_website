"use client";

import { Eye, FileText, Trash2, Upload } from "lucide-react";
import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { toast } from "sonner";
import type { PdfAcceptedResult } from "@/components/customui/PdfPreviewDialog";

const PdfPreviewDialog = dynamic(
  () =>
    import("@/components/customui/PdfPreviewDialog").then(
      (mod) => mod.PdfPreviewDialog,
    ),
  { ssr: false },
);

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatBytes,
  type PdfSpaceSavings,
  validatePdfFileBasics,
} from "@/lib/pdf/pdfUtils";
import { cn } from "@/lib/utils";
import {
  PDF_MAX_INPUT_BYTES,
  PDF_MAX_UNOPTIMIZED_BYTES,
} from "@/types/client-constants";

interface PdfUploadFieldProps {
  value?: File | null;
  onChange(file: File | undefined): void;
  disabled?: boolean;
  id?: string;
  preferredMaxPages?: number;
}

export function PdfUploadField({
  value,
  onChange,
  disabled = false,
  id,
  preferredMaxPages,
}: PdfUploadFieldProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [isPreviewingCurrent, setIsPreviewingCurrent] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [lastSavings, setLastSavings] = useState<PdfSpaceSavings | null>(null);
  const [isCurrentOptimized, setIsCurrentOptimized] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const handleIncomingFile = (file: File | null | undefined) => {
    if (!file) {
      return;
    }
    setInlineError(null);

    // Cheap synchronous check before opening dialog or instantiating WASM worker
    const check = validatePdfFileBasics(file);
    if (!check.ok) {
      setInlineError(check.error);
      toast.error(check.error);
      return;
    }

    setPendingFile(file);
    setIsPreviewingCurrent(false);
    setDialogOpen(true);
  };

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    // Reset input value so selecting the same file again triggers onChange
    event.target.value = "";
    handleIncomingFile(selected);
  };

  const handleDragOver = (event: React.DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!disabled) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (event: React.DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (event: React.DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (disabled) {
      return;
    }
    const dropped = event.dataTransfer.files?.[0];
    handleIncomingFile(dropped);
  };

  const handleAccept = (result: PdfAcceptedResult) => {
    setLastSavings(result.savings);
    setIsCurrentOptimized(result.usedDeepOptimization);
    setInlineError(null);
    onChange(result.file);
  };

  const handleRemove = () => {
    setLastSavings(null);
    setIsCurrentOptimized(false);
    setInlineError(null);
    onChange(undefined);
  };

  const selectedFile = value instanceof File ? value : null;

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept="application/pdf,.pdf"
        disabled={disabled}
        onChange={handleInputChange}
        className="sr-only"
      />

      {selectedFile ? (
        <div className="flex flex-col gap-2 rounded-lg border bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-2.5">
            <FileText className="size-5 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">
                {selectedFile.name}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>{formatBytes(selectedFile.size)}</span>
                {lastSavings?.didShrink ? (
                  <Badge variant="secondary" className="text-[11px]">
                    Saved {formatBytes(lastSavings.savedBytes)} (
                    {lastSavings.savedPercent}%)
                  </Badge>
                ) : null}
              </div>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => {
                setPendingFile(selectedFile);
                setIsPreviewingCurrent(true);
                setDialogOpen(true);
              }}>
              <Eye data-icon="inline-start" />
              Preview
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => inputRef.current?.click()}>
              Replace
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={handleRemove}
              aria-label="Remove PDF">
              <Trash2 />
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            "flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed bg-white px-4 py-6 text-center transition-colors",
            isDragging
              ? "border-primary bg-primary/5"
              : "border-muted-foreground/25 hover:border-primary/50 hover:bg-muted/30",
            disabled && "cursor-not-allowed opacity-50",
          )}>
          <Upload className="size-6 text-muted-foreground" />
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              Drop your PDF here or click to browse
            </span>
            <span className="text-xs text-muted-foreground">
              PDF only · Recommended under{" "}
              {formatBytes(PDF_MAX_UNOPTIMIZED_BYTES)} (max{" "}
              {formatBytes(PDF_MAX_INPUT_BYTES)})
            </span>
          </div>
        </button>
      )}

      {inlineError ? (
        <p className="text-xs text-destructive">{inlineError}</p>
      ) : null}

      {dialogOpen && pendingFile ? (
        <PdfPreviewDialog
          file={pendingFile}
          open={dialogOpen}
          onOpenChange={(nextOpen) => {
            setDialogOpen(nextOpen);
            if (!nextOpen) {
              setPendingFile(null);
              setIsPreviewingCurrent(false);
            }
          }}
          onAccept={handleAccept}
          preferredMaxPages={preferredMaxPages}
          initialUsedDeepOptimization={
            isPreviewingCurrent && isCurrentOptimized
          }
        />
      ) : null}
    </div>
  );
}
