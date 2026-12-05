import {
  ArrowLeftIcon,
  CalendarIcon,
  ChevronDownIcon,
  ListTreeIcon,
  UserIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BlogPostContent } from "@/components/blog/BlogPostContent";
import { ScrollToTopButton } from "@/components/blog/ScrollToTopButton";
import { ShareBlogDialog } from "@/components/blog/ShareBlogDialog";
import { TableOfContents } from "@/components/blog/TableOfContents";
import { Button } from "@/components/ui/button";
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

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
});

async function getPublishedBlogSlugs() {
  "use cache";
  cacheTag("blogs");
  cacheLife("hours");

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
  cacheLife("hours");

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

  const { contentWithIds, headings } = prepareContentWithHeadings(
    Array.isArray(post.content) ? post.content : [],
  );
  const hasToc = headings.length > 0;

  return (
    <article
      className={
        hasToc
          ? "container mx-auto max-w-6xl px-4 py-6 sm:py-10"
          : "container mx-auto max-w-5xl px-4 py-6 sm:py-10"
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

      <header className="flex flex-col gap-4">
        <h1 className="break-words font-bold text-2xl tracking-tight sm:text-4xl">
          {post.title}
        </h1>

        {post.description ? (
          <p className="max-w-3xl text-base text-muted-foreground sm:text-lg">
            {post.description}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-muted-foreground text-sm">
          <span className="flex items-center gap-1.5">
            <UserIcon className="size-4 shrink-0" />
            {post.author?.name ?? "HackKU"}
          </span>
          <time
            dateTime={post.createdAt.toISOString()}
            className="flex items-center gap-1.5 tabular-nums">
            <CalendarIcon className="size-4 shrink-0" />
            {dateFormatter.format(post.createdAt)}
          </time>
          <ShareBlogDialog slug={post.slug} title={post.title} />
        </div>

        {post.thumbnail ? (
          <div className="relative mt-2 aspect-video w-full overflow-hidden rounded-xl border bg-muted">
            <Image
              src={post.thumbnail}
              alt={post.title}
              fill
              priority
              sizes="(max-width: 1024px) 100vw, 1152px"
              className="object-cover"
            />
          </div>
        ) : null}
      </header>

      <Separator className="my-6 sm:my-8" />

      {hasToc ? (
        <details className="mb-6 rounded-xl border bg-card p-4 shadow-xs lg:hidden">
          <summary className="flex cursor-pointer list-none items-center justify-between font-semibold text-sm">
            <span className="flex items-center gap-2">
              <ListTreeIcon className="size-4" />
              On this page
            </span>
            <ChevronDownIcon className="size-4 text-muted-foreground" />
          </summary>
          <div className="mt-3 border-t pt-3">
            <TableOfContents headings={headings} />
          </div>
        </details>
      ) : null}

      <div
        className={
          hasToc
            ? "grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_260px]"
            : "block"
        }>
        <div className="min-w-0 overflow-x-auto rounded-xl border bg-card p-4 shadow-xs sm:p-8 lg:p-10">
          <BlogPostContent content={contentWithIds} />
        </div>

        {hasToc ? (
          <aside className="sticky top-28 hidden max-h-[calc(100vh-8rem)] overflow-y-auto rounded-xl border bg-card p-5 shadow-xs lg:block">
            <TableOfContents headings={headings} />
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
