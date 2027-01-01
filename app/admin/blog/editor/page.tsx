import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { BlogEditorWorkspace } from "@/components/admin/blog/BlogEditorWorkspace";
import { Skeleton } from "@/components/ui/skeleton";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { InitialBlogEditorData } from "@/types/schemas/blog";

interface AdminBlogEditorPageProps {
  searchParams: Promise<{ id?: string }>;
}

async function AdminBlogEditorContent({
  searchParams,
}: AdminBlogEditorPageProps) {
  await connection();

  const [{ id }, session] = await Promise.all([
    searchParams,
    auth.api.getSession({
      headers: await headers(),
      query: { disableCookieCache: true },
    }),
  ]);

  if (id) {
    await hasPermissions(session, { blog_posts: ["manage"] });

    const post = await db.query.blogs.findFirst({
      where: { id },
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
            name: true,
          },
        },
      },
    });

    if (!post) {
      notFound();
    }

    const initialBlog: InitialBlogEditorData = {
      id: post.id,
      slug: post.slug,
      title: post.title,
      description: post.description,
      thumbnail: post.thumbnail,
      content: Array.isArray(post.content) ? post.content : [],
      published: post.published,
      authorName: post.author?.name ?? "HackKU Organizing Team",
      createdAt: post.createdAt.toISOString(),
      updatedAt: post.updatedAt.toISOString(),
    };

    return (
      <BlogEditorWorkspace key={post.id} initialBlog={initialBlog} canSave />
    );
  }

  await hasPermissions(session, { blog_posts: ["create"] });

  const currentUser = session
    ? await db.query.user.findFirst({
        where: { id: session.session.userId },
        columns: { name: true },
      })
    : null;

  return (
    <BlogEditorWorkspace
      key={`new-${crypto.randomUUID()}`}
      initialBlog={null}
      currentAuthorName={currentUser?.name ?? "HackKU Organizing Team"}
      canSave
    />
  );
}

function AdminBlogEditorSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <Skeleton className="h-14 w-full rounded-lg" />
      <Skeleton className="h-64 w-full rounded-lg" />
      <Skeleton className="h-96 w-full rounded-lg" />
    </div>
  );
}

export default function AdminBlogEditorPage({
  searchParams,
}: AdminBlogEditorPageProps) {
  return (
    <Suspense fallback={<AdminBlogEditorSkeleton />}>
      <AdminBlogEditorContent searchParams={searchParams} />
    </Suspense>
  );
}
