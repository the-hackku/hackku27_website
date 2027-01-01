"use client";

import { ImageIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { BlogThumbnail } from "@/components/blog/BlogThumbnail";
import { useUploadFile } from "@/components/hooks/use-upload-file";
import { AspectRatio } from "@/components/ui/aspect-ratio";
import { Button } from "@/components/ui/button";
import { Card, CardFooter } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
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
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const { isUploading, progress, uploadFile } = useUploadFile({
    onUploadComplete: (file) => {
      setDimensions(null);
      onChange(file.url);
    },
  });

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      await uploadFile(file);
    } finally {
      if (inputRef.current) {
        inputRef.current.value = "";
      }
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
        <Card size="sm" className="gap-0 bg-muted/30 py-0">
          <AspectRatio ratio={16 / 9} className="w-full overflow-hidden">
            <BlogThumbnail
              key={value}
              src={value}
              alt="Blog thumbnail preview"
              unoptimized
              onImageLoad={setDimensions}
            />
          </AspectRatio>
          <CardFooter className="justify-between gap-2 border-t bg-background/95 px-2.5 py-2 [.border-t]:pt-2">
            <span className="text-muted-foreground text-xs tabular-nums">
              {dimensions ? `${dimensions.width} × ${dimensions.height}` : ""}
            </span>
            <div className="flex items-center gap-2">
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
                onClick={() => {
                  setDimensions(null);
                  onChange(null);
                }}>
                <Trash2Icon data-icon="inline-start" />
                Remove
              </Button>
            </div>
          </CardFooter>
        </Card>
      ) : (
        <Empty className="gap-3 border bg-muted/20 px-4 py-6">
          <EmptyHeader className="gap-1">
            <EmptyMedia variant="icon">
              <ImageIcon />
            </EmptyMedia>
            <EmptyTitle className="text-sm">No thumbnail uploaded</EmptyTitle>
            <EmptyDescription className="text-xs">
              Recommended 16:9 image (PNG, JPG, WebP)
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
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
          </EmptyContent>
        </Empty>
      )}
    </div>
  );
}
