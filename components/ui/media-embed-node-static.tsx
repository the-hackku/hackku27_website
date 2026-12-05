import { parseTwitterUrl, parseVideoUrl } from "@platejs/media";
import { ExternalLinkIcon } from "lucide-react";
import type {
  TCaptionProps,
  TMediaEmbedElement,
  TResizableProps,
} from "platejs";
import { NodeApi, sanitizeUrl } from "platejs";
import type { SlateElementProps } from "platejs/static";
import { SlateElement } from "platejs/static";
import { Tweet } from "react-tweet";

export function MediaEmbedElementStatic(
  props: SlateElementProps<
    TMediaEmbedElement & TCaptionProps & TResizableProps
  >,
) {
  const { align = "center", caption, url: rawUrl, width } = props.element;
  const url =
    sanitizeUrl(rawUrl, {
      allowedSchemes: ["http", "https"],
      permitInvalid: false,
    }) ?? "";

  const videoEmbed = url ? parseVideoUrl(url) : undefined;
  const tweetEmbed = url ? parseTwitterUrl(url) : undefined;
  const captionText =
    Array.isArray(caption) && caption.length > 0 && caption[0]
      ? NodeApi.string(caption[0]).trim()
      : "";

  let iframeSrc: string | null = null;
  let iframeTitle = "Embedded media";

  if (videoEmbed?.provider === "youtube" && videoEmbed.id) {
    iframeSrc = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoEmbed.id)}`;
    iframeTitle = "Embedded YouTube video";
  } else if (videoEmbed?.provider === "vimeo" && videoEmbed.id) {
    iframeSrc = `https://player.vimeo.com/video/${encodeURIComponent(videoEmbed.id)}`;
    iframeTitle = "Embedded Vimeo video";
  } else if (videoEmbed?.url) {
    const safeEmbedUrl = sanitizeUrl(videoEmbed.url, {
      allowedSchemes: ["https"],
      permitInvalid: false,
    });
    if (safeEmbedUrl) {
      iframeSrc = safeEmbedUrl;
    }
  }

  return (
    <SlateElement className="py-2.5" {...props}>
      <div style={{ textAlign: align }}>
        <figure
          className="group relative m-0 inline-block w-full max-w-full"
          style={{ width: width ?? (tweetEmbed?.id ? 550 : "100%") }}>
          {iframeSrc ? (
            <div className="relative aspect-video w-full overflow-hidden rounded-lg border bg-muted">
              <iframe
                src={iframeSrc}
                title={iframeTitle}
                loading="lazy"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
                className="absolute inset-0 size-full border-0"
              />
            </div>
          ) : tweetEmbed?.id ? (
            <div className="mx-auto max-w-[550px]">
              <Tweet id={tweetEmbed.id} />
            </div>
          ) : url ? (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border bg-muted/40 px-4 py-3 font-medium text-primary text-sm underline underline-offset-4 hover:bg-muted">
              <span className="truncate">{url}</span>
              <ExternalLinkIcon
                aria-hidden="true"
                className="size-3.5 shrink-0"
              />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}

          {captionText ? (
            <figcaption className="mx-auto mt-2 max-w-full text-center text-muted-foreground text-sm">
              {captionText}
            </figcaption>
          ) : null}
        </figure>
      </div>
      {props.children}
    </SlateElement>
  );
}
