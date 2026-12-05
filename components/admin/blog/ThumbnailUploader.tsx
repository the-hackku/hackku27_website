"use client";

import { ImageIcon, Trash2Icon, UploadIcon } from "lucide-react";
import Image from "next/image";
import { useRef } from "react";
import { useUploadFile } from "@/components/hooks/use-upload-file";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

interface ThumbnailUploaderProps {
  value: string | null;
  onChange(url: string | null): void;
  disabled?: boolean;
}

export function ThumbnailUploader({
  value,
  onChange,
  disabled = false,
}: ThumbnailUploaderProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const { isUploading, progress, uploadFile } = useUploadFile({
    onUploadComplete: (file) => {
      onChange(file.url);
    },
  });

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    await uploadFile(file);
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        disabled={disabled || isUploading}
        onChange={handleFileChange}
        aria-label="Upload thumbnail image"
      />

      {value ? (
        <div className="relative overflow-hidden rounded-lg border bg-muted/30">
          <div className="relative aspect-video w-full">
            <Image
              src={value}
              alt="Blog thumbnail preview"
              fill
              unoptimized
              className="object-cover"
            />
          </div>
          <div className="flex items-center justify-end gap-2 border-t bg-background/95 p-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || isUploading}
              onClick={() => inputRef.current?.click()}>
              {isUploading ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <UploadIcon data-icon="inline-start" />
              )}
              {isUploading ? `Uploading ${progress}%` : "Replace"}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={disabled || isUploading}
              onClick={() => onChange(null)}>
              <Trash2Icon data-icon="inline-start" />
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/20 px-4 py-6 text-center">
          <ImageIcon className="size-8 text-muted-foreground" />
          <div className="flex flex-col gap-0.5">
            <p className="font-medium text-sm">No thumbnail uploaded</p>
            <p className="text-muted-foreground text-xs">
              Recommended 16:9 image (PNG, JPG, WebP)
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || isUploading}
            onClick={() => inputRef.current?.click()}>
            {isUploading ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <UploadIcon data-icon="inline-start" />
            )}
            {isUploading ? `Uploading ${progress}%` : "Upload thumbnail"}
          </Button>
        </div>
      )}
    </div>
  );
}
