import { getLinkAttributes } from "@platejs/link";
import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import type { TLinkElement } from "platejs";
import type { SlateElementProps } from "platejs/static";
import { SlateElement } from "platejs/static";
import { cn } from "@/lib/utils";

function isInternalHref(href: string): boolean {
  return (href.startsWith("/") && !href.startsWith("//")) || href.startsWith("#");
}

export function LinkElementStatic(props: SlateElementProps<TLinkElement>) {
  const linkAttributes = getLinkAttributes(props.editor, props.element);
  const href =
    typeof linkAttributes.href === "string"
      ? linkAttributes.href
      : typeof props.element.url === "string"
        ? props.element.url
        : "";

  const linkClassName = cn(
    "font-medium text-primary underline decoration-primary underline-offset-4",
  );

  if (href && isInternalHref(href)) {
    return (
      <SlateElement {...props} as="span" className="inline">
        <Link href={href} className={linkClassName}>
          {props.children}
        </Link>
      </SlateElement>
    );
  }

  return (
    <SlateElement
      {...props}
      as="a"
      className={linkClassName}
      attributes={{
        ...props.attributes,
        ...linkAttributes,
        target: "_blank",
        rel: "noopener noreferrer",
      }}>
      {props.children}
      <ExternalLinkIcon
        aria-hidden="true"
        className="ml-1 inline-block size-3.5 align-text-top"
      />
      <span className="sr-only"> (opens in a new tab)</span>
    </SlateElement>
  );
}
