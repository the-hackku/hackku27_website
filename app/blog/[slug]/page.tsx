import {
  ArrowLeftIcon,
  CalendarIcon,
  ClockIcon,
  HistoryIcon,
  UserIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BlogPostContent } from "@/components/blog/BlogPostContent";
import { BlogThumbnail } from "@/components/blog/BlogThumbnail";
import { MobileTableOfContents } from "@/components/blog/MobileTableOfContents";
import { ScrollToTopButton } from "@/components/blog/ScrollToTopButton";
import { ShareBlogDialog } from "@/components/blog/ShareBlogDialog";
import { TableOfContents } from "@/components/blog/TableOfContents";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { db } from "@/lib/db";

interface BlogPostPageProps {
  params: Promise<{ slug: string }>;
}

const HEADING_TYPES: Record<string, number> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

const NON_ALPHANUMERIC_REGEX = /[^a-z0-9]+/g;
const EDGE_HYPHEN_REGEX = /^-+|-+$/g;
const WHITESPACE_REGEX = /\s+/;

function estimateReadMinutes(nodes: unknown[]): number {
  const text = nodes.map(extractNodeText).join(" ").trim();
  if (!text) {
    return 1;
  }
  const words = text.split(WHITESPACE_REGEX).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

function extractNodeText(node: unknown): string {
  if (!node || typeof node !== "object") {
    return "";
  }
  const record = node as Record<string, unknown>;
  if (typeof record.text === "string") {
    return record.text;
  }
  if (Array.isArray(record.children)) {
    return record.children.map(extractNodeText).join("");
  }
  return "";
}

function headingSlug(text: string): string {
  const base = text
    .toLowerCase()
    .trim()
    .replace(NON_ALPHANUMERIC_REGEX, "-")
    .replace(EDGE_HYPHEN_REGEX, "");
  return base.length > 0 ? base : "section";
}

function prepareContentWithHeadings(content: unknown[]) {
  const usedIds = new Map<string, number>();
  const headings: { id: string; text: string; level: number }[] = [];

  function walk(nodes: unknown[]): unknown[] {
    return nodes.map((item) => {
      if (!item || typeof item !== "object") {
        return item;
      }
      const record = item as Record<string, unknown>;
      const type = typeof record.type === "string" ? record.type : "";
      const level = HEADING_TYPES[type];

      if (level) {
        const text = extractNodeText(record).trim();
        if (text.length > 0) {
          const existingId =
            typeof record.id === "string" && record.id.trim().length > 0
              ? record.id.trim()
              : headingSlug(text);
          const count = usedIds.get(existingId) ?? 0;
          usedIds.set(existingId, count + 1);
          const uniqueId =
            count === 0 ? existingId : `${existingId}-${count + 1}`;

          headings.push({ id: uniqueId, text, level });
          return { ...record, id: uniqueId };
        }
      }

      if (Array.isArray(record.children)) {
        return { ...record, children: walk(record.children) };
      }

      return item;
    });
  }

  return {
    contentWithIds: walk(content),
    headings,
  };
}

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

async function getPublishedBlogSlugs() {
  "use cache";
  cacheTag("blogs");
  cacheLife("weeks");

  return await db.query.blogs.findMany({
    where: { published: true },
    columns: {
      slug: true,
    },
  });
}

async function getPublishedBlogBySlug(slug: string) {
  "use cache";
  cacheTag("blogs");
  cacheTag(`blog-${slug}`);
  cacheLife("weeks");

  return await db.query.blogs.findFirst({
    where: {
      slug,
      published: true,
    },
    columns: {
      id: true,
      slug: true,
      title: true,
      description: true,
      thumbnail: true,
      content: true,
      published: true,
      createdAt: true,
      updatedAt: true,
    },
    with: {
      author: {
        columns: {
          id: true,
          name: true,
        },
      },
      lastEditor: {
        columns: {
          id: true,
          name: true,
        },
      },
    },
  });
}

async function BlogPostArticle({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = await getPublishedBlogBySlug(slug);

  if (!post?.published) {
    notFound();
  }

  const rawContent = Array.isArray(post.content) ? post.content : [];
  const { contentWithIds, headings } = prepareContentWithHeadings(rawContent);
  const readMinutes = estimateReadMinutes(rawContent);
  const hasToc = headings.length > 0;

  return (
    <article
      className={
        hasToc
          ? "container mx-auto -mt-14 max-w-6xl px-4 pt-0 pb-6 sm:mt-0 sm:py-10"
          : "container mx-auto -mt-14 max-w-5xl px-4 pt-0 pb-6 sm:mt-0 sm:py-10"
      }>
      <div className="mb-6">
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={<Link href="/blog" />}>
          <ArrowLeftIcon data-icon="inline-start" />
          Back to Blog
        </Button>
      </div>

      <header className="flex flex-col gap-5">
        {post.thumbnail ? (
          <div className="relative h-72 w-full overflow-hidden rounded-xl border bg-muted sm:h-96 lg:h-[26rem]">
            <BlogThumbnail
              src={post.thumbnail}
              alt={post.title}
              priority
              sizes="(max-width: 1024px) 100vw, 1152px"
            />
          </div>
        ) : null}

        <h1 className="break-words font-bold text-3xl leading-tight tracking-tight sm:text-5xl">
          {post.title}
        </h1>

        {post.description ? (
          <p className="max-w-3xl text-lg text-muted-foreground/80 leading-relaxed sm:text-xl">
            {post.description}
          </p>
        ) : null}

        <div className="flex flex-col gap-2.5 text-muted-foreground text-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              <UserIcon className="size-4 shrink-0 text-muted-foreground" />
              {post.author?.name ?? "HackKU Organizing Team"}
            </span>
            <Separator
              orientation="vertical"
              className="hidden h-3.5 sm:block"
            />
            <span className="flex items-center gap-1.5 tabular-nums">
              <ClockIcon className="size-4 shrink-0" />~{readMinutes} min read
            </span>
            <Separator
              orientation="vertical"
              className="hidden h-3.5 sm:block"
            />
            <ShareBlogDialog slug={post.slug} title={post.title} />
          </div>

          <div className="flex flex-col gap-1 text-muted-foreground/80 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
            <time
              dateTime={post.createdAt.toISOString()}
              className="flex items-center gap-1.5 tabular-nums">
              <CalendarIcon className="size-3.5 shrink-0" />
              <span>Published: {dateTimeFormatter.format(post.createdAt)}</span>
            </time>
            <Separator
              orientation="vertical"
              className="hidden h-3.5 sm:block"
            />
            <time
              dateTime={post.updatedAt.toISOString()}
              className="flex items-center gap-1.5 tabular-nums">
              <HistoryIcon className="size-3.5 shrink-0" />
              <span>Updated: {dateTimeFormatter.format(post.updatedAt)}</span>
            </time>
          </div>
        </div>
      </header>

      <Separator className="my-6 sm:my-8" />

      {hasToc ? (
        <MobileTableOfContents>
          <TableOfContents headings={headings} />
        </MobileTableOfContents>
      ) : null}

      <div
        className={
          hasToc
            ? "grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_240px] lg:gap-5"
            : "block"
        }>
        <Card className="min-w-0 py-0">
          <CardContent className="overflow-x-auto p-5 sm:p-8">
            <BlogPostContent content={contentWithIds} />
          </CardContent>
        </Card>

        {hasToc ? (
          <aside className="sticky top-28 hidden lg:block">
            <Card className="max-h-[calc(100vh-8rem)] overflow-y-auto py-0">
              <CardContent className="p-5">
                <TableOfContents headings={headings} />
              </CardContent>
            </Card>
          </aside>
        ) : null}
      </div>

      <ScrollToTopButton />
    </article>
  );
}

function BlogPostSkeleton() {
  return (
    <div className="container mx-auto max-w-6xl px-4 py-6 sm:py-10">
      <Skeleton className="mb-6 h-8 w-28" />
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-3/4" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="aspect-video w-full rounded-xl" />
      </div>
    </div>
  );
}

// biome-ignore lint/style/useComponentExportOnlyModules: Next.js App Router page export
export async function generateStaticParams() {
  const rows = await getPublishedBlogSlugs();
  return rows.map((row) => ({ slug: row.slug }));
}

// biome-ignore lint/style/useComponentExportOnlyModules: Next.js App Router page export
export async function generateMetadata({
  params,
}: BlogPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPublishedBlogBySlug(slug);

  if (!post) {
    return {
      title: "Post Not Found | HackKU Blog",
    };
  }

  return {
    title: `${post.title} | HackKU Blog`,
    description: post.description || undefined,
    openGraph: {
      title: post.title,
      description: post.description || undefined,
      type: "article",
      images: post.thumbnail ? [{ url: post.thumbnail }] : undefined,
    },
  };
}

export default function BlogPostPage({ params }: BlogPostPageProps) {
  return (
    <Suspense fallback={<BlogPostSkeleton />}>
      <BlogPostArticle params={params} />
    </Suspense>
  );
}
