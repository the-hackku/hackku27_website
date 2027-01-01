import type { JsonLdDocument } from "@/lib/utils";

interface JsonLdProps {
  data: JsonLdDocument;
}

export function JsonLd({ data }: JsonLdProps) {
  const serialized = JSON.stringify(data).replace(/</g, "\\u003c");

  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: Safe JSON-LD serialization with `<` escaped to `\u003c`
      dangerouslySetInnerHTML={{ __html: serialized }}
    />
  );
}
