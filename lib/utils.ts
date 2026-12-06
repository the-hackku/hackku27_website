import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import constants from "@/constants";

const NON_ALPHANUMERIC_REGEX = /[^a-z0-9]+/g;
const LEADING_TRAILING_UNDERSCORE_REGEX = /^_+|_+$/g;
const TRAILING_SLASH_REGEX = /\/+$/;

const SITE_ORGANIZATION_NAME = "HackKU";
const SITE_LOGO_PATH = "/images/branding/logo_color.png";
const SITE_SAME_AS_URLS = [
  "https://www.instagram.com/thehackku/",
  "https://www.linkedin.com/company/hackku/about/",
  "https://github.com/the-hackku",
] as const;

interface JsonLdObject {
  "@context"?: "https://schema.org";
  "@type"?: string;
  [key: string]: unknown;
}

interface BlogIndexSchemaInput {
  name: string;
  description?: string | null;
}

interface BlogPostingSchemaInput {
  slug: string;
  title: string;
  description?: string | null;
  image?: string | null;
  datePublished: Date | string;
  dateModified: Date | string;
  authorName?: string | null;
  keywords?: string[];
}

interface BreadcrumbItemInput {
  name: string;
  path: string;
}

function toIsoDate(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

export type JsonLdDocument =
  | JsonLdObject
  | {
      "@context": "https://schema.org";
      "@graph": JsonLdObject[];
    };

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDecimal(value: number, digits = 2): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .trim()
    .replace(NON_ALPHANUMERIC_REGEX, "_")
    .replace(LEADING_TRAILING_UNDERSCORE_REGEX, "");

  return slug.length > 0 ? slug.slice(0, 120) : "untitled_post";
}

export function getSiteBaseUrl(): string {
  const rawUrl = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
  return rawUrl.replace(TRAILING_SLASH_REGEX, "");
}

export function toAbsoluteUrl(pathOrUrl: string): string {
  return new URL(pathOrUrl, `${getSiteBaseUrl()}/`).toString();
}

export function buildSiteJsonLd(): JsonLdDocument {
  const baseUrl = getSiteBaseUrl();
  const orgId = `${baseUrl}/#organization`;
  const websiteId = `${baseUrl}/#website`;

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": orgId,
        name: SITE_ORGANIZATION_NAME,
        url: baseUrl,
        logo: {
          "@type": "ImageObject",
          url: toAbsoluteUrl(SITE_LOGO_PATH),
        },
        sameAs: [...SITE_SAME_AS_URLS],
      },
      {
        "@type": "WebSite",
        "@id": websiteId,
        name: constants.hackathonName,
        url: baseUrl,
        publisher: {
          "@id": orgId,
        },
      },
    ],
  };
}

export function buildBlogIndexJsonLd(
  input: BlogIndexSchemaInput,
): JsonLdDocument {
  const baseUrl = getSiteBaseUrl();
  const blogUrl = toAbsoluteUrl("/blog");
  const description = input.description?.trim();

  const schema: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "Blog",
    "@id": `${blogUrl}#blog`,
    url: blogUrl,
    name: input.name.trim(),
    publisher: {
      "@id": `${baseUrl}/#organization`,
    },
  };

  if (description) {
    schema.description = description;
  }

  return schema;
}

export function buildBlogPostingJsonLd(
  input: BlogPostingSchemaInput,
): JsonLdDocument {
  const baseUrl = getSiteBaseUrl();
  const postUrl = toAbsoluteUrl(`/blog/${input.slug}`);
  const description = input.description?.trim();
  const image = input.image?.trim();
  const authorName = input.authorName?.trim();
  const keywords = input.keywords
    ?.map((keyword) => keyword.trim())
    .filter(Boolean);

  const schema: JsonLdObject = {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    "@id": `${postUrl}#article`,
    headline: input.title.trim(),
    datePublished: toIsoDate(input.datePublished),
    dateModified: toIsoDate(input.dateModified),
    author: authorName
      ? {
          "@type": "Person",
          name: authorName,
        }
      : {
          "@type": "Organization",
          name: SITE_ORGANIZATION_NAME,
          url: baseUrl,
        },
    publisher: {
      "@type": "Organization",
      "@id": `${baseUrl}/#organization`,
      name: SITE_ORGANIZATION_NAME,
      logo: {
        "@type": "ImageObject",
        url: toAbsoluteUrl(SITE_LOGO_PATH),
      },
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": postUrl,
    },
  };

  if (description) {
    schema.description = description;
  }

  if (image) {
    schema.image = toAbsoluteUrl(image);
  }

  if (keywords && keywords.length > 0) {
    schema.keywords = keywords;
  }

  return schema;
}

export function buildBreadcrumbJsonLd(
  items: BreadcrumbItemInput[],
): JsonLdDocument {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((entry, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: entry.name.trim(),
      item: toAbsoluteUrl(entry.path),
    })),
  };
}
