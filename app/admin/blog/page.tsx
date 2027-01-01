import { forbidden } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { BlogListTable } from "@/components/admin/blog/BlogListTable";
import { Skeleton } from "@/components/ui/skeleton";
import {
  getAuthorizedAdminSessionNoThrow,
  getAuthorizedSession,
} from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { AdminBlogRow } from "@/types/schemas/blog";

async function AdminBlogContent() {
  await connection();

  await getAuthorizedSession({ skipCache: true });

  const [createSession, manageSession, deleteSession] = await Promise.all([
    getAuthorizedAdminSessionNoThrow(
      { skipCache: true },
      { blog_posts: ["create"] },
    ),
    getAuthorizedAdminSessionNoThrow(
      { skipCache: true },
      { blog_posts: ["manage"] },
    ),
    getAuthorizedAdminSessionNoThrow(
      { skipCache: true },
      { blog_posts: ["delete"] },
    ),
  ]);

  const canCreate = Boolean(createSession);
  const canManage = Boolean(manageSession);
  const canDelete = Boolean(deleteSession);

  if (!(canCreate || canManage || canDelete)) {
    forbidden();
  }

  const rows = await db.query.blogs.findMany({
    orderBy: { updatedAt: "desc" },
    columns: {
      id: true,
      slug: true,
      title: true,
      description: true,
      thumbnail: true,
      published: true,
      createdAt: true,
      updatedAt: true,
    },
    with: {
      author: {
        columns: {
          name: true,
        },
      },
    },
  });

  const formattedBlogs: AdminBlogRow[] = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    thumbnail: row.thumbnail,
    published: row.published,
    authorName: row.author?.name ?? "Unknown",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));

  return (
    <BlogListTable
      blogs={formattedBlogs}
      capabilities={{ canCreate, canManage, canDelete }}
    />
  );
}

function AdminBlogSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-9 w-28" />
      </div>
      <Skeleton className="h-64 w-full rounded-lg" />
    </div>
  );
}

export default function AdminBlogPage() {
  return (
    <Suspense fallback={<AdminBlogSkeleton />}>
      <AdminBlogContent />
    </Suspense>
  );
}
