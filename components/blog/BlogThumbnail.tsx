"use client";

import Image from "next/image";
import { useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface BlogThumbnailProps {
  src: string;
  alt: string;
  sizes?: string;
  preload?: boolean;
  unoptimized?: boolean;
  className?: string;
  onImageLoad?(dimensions: { width: number; height: number }): void;
}

export function BlogThumbnail({
  src,
  alt,
  sizes,
  preload = false,
  unoptimized = false,
  className,
  onImageLoad,
}: BlogThumbnailProps) {
  const [loaded, setLoaded] = useState(false);

  return (
    <>
      {!loaded ? (
        <Skeleton
          aria-hidden="true"
          className="absolute inset-0 size-full rounded-none"
        />
      ) : null}
      <Image
        src={src}
        alt={alt}
        fill
        preload={preload}
        loading={preload ? "eager" : "lazy"}
        unoptimized={unoptimized}
        sizes={sizes}
        onLoad={(event) => {
          setLoaded(true);
          onImageLoad?.({
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          });
        }}
        onError={() => setLoaded(true)}
        className={cn(
          "object-cover transition-opacity duration-300",
          loaded ? "opacity-100" : "opacity-0",
          className,
        )}
      />
    </>
  );
}
