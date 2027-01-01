import { NewspaperIcon } from "lucide-react";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import { PaginatedBlogGrid } from "@/components/blog/PaginatedBlogGrid";
import { JsonLd } from "@/components/JsonLd";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { db } from "@/lib/db";
import { buildBlogIndexJsonLd } from "@/lib/utils";

async function getPublishedBlogs() {
  "use cache";
  cacheTag("blogs");
  cacheLife("weeks");

  return await db.query.blogs.findMany({
    where: { published: true },
    orderBy: { createdAt: "desc" },
    columns: {
      id: true,
      slug: true,
      title: true,
      description: true,
      thumbnail: true,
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
    },
  });
}

export const metadata: Metadata = {
  title: "Blog | HackKU",
  description:
    "Announcements, engineering stories, and updates from the HackKU organizing team.",
};

export default async function BlogIndexPage() {
  const posts = await getPublishedBlogs();

  return (
    <section className="container mx-auto max-w-6xl px-4 py-6 sm:py-10">
      <JsonLd
        data={buildBlogIndexJsonLd({
          name: "HackKU Blog",
          description:
            "Announcements, engineering stories, and updates from the HackKU organizing team.",
        })}
      />
      <div className="mb-8 flex flex-col gap-2 sm:mb-10">
        <h1 className="font-bold text-3xl tracking-tight sm:text-4xl">
          HackKU Blog
        </h1>
        <p className="max-w-2xl text-muted-foreground">
          Announcements, guides, and stories from the HackKU organizing team.
        </p>
      </div>

      {posts.length === 0 ? (
        <Empty className="border bg-card py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <NewspaperIcon />
            </EmptyMedia>
            <EmptyTitle>No posts published yet</EmptyTitle>
            <EmptyDescription>
              Check back soon for announcements and updates from HackKU.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <PaginatedBlogGrid posts={posts} />
      )}
    </section>
  );
}
