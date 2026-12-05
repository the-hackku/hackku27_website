"use client";

import { CheckIcon, LinkIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

interface HeadingAnchorLinkProps {
  id: string;
}

export function HeadingAnchorLink({ id }: HeadingAnchorLinkProps) {
  const [copied, setCopied] = useState(false);

  async function handleClick() {
    try {
      const url = `${window.location.origin}${window.location.pathname}#${id}`;
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success("Section link copied.");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback: anchor navigation still updates the URL hash
    }
  }

  return (
    <a
      href={`#${id}`}
      onClick={handleClick}
      aria-label="Copy link to this section"
      title="Copy link to this section"
      className="ml-2 inline-flex items-center rounded-sm align-middle text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100">
      {copied ? (
        <CheckIcon className="size-4 text-primary" />
      ) : (
        <LinkIcon className="size-4" />
      )}
    </a>
  );
}
