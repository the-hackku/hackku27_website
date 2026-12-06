import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BlogPostView } from "@/components/blog/BlogPostView";
import { JsonLd } from "@/components/JsonLd";
import { Skeleton } from "@/components/ui/skeleton";
import { db } from "@/lib/db";
import { buildBlogPostingJsonLd, buildBreadcrumbJsonLd } from "@/lib/utils";

interface BlogPostPageProps {
  params: Promise<{ slug: string }>;
}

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

  return (
    <>
      <JsonLd
        data={buildBlogPostingJsonLd({
          slug: post.slug,
          title: post.title,
          description: post.description,
          image: post.thumbnail,
          datePublished: post.createdAt,
          dateModified: post.updatedAt,
          authorName: post.author?.name,
        })}
      />
      <JsonLd
        data={buildBreadcrumbJsonLd([
          { name: "Home", path: "/" },
          { name: "Blog", path: "/blog" },
          { name: post.title, path: `/blog/${post.slug}` },
        ])}
      />
      <BlogPostView
        post={{
          slug: post.slug,
          title: post.title,
          description: post.description,
          thumbnail: post.thumbnail,
          content: Array.isArray(post.content) ? post.content : [],
          authorName: post.author?.name ?? "HackKU Organizing Team",
          createdAt: post.createdAt,
          updatedAt: post.updatedAt,
        }}
      />
    </>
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
