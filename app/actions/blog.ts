"use server";

import { eq } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { headers } from "next/headers";
import { blogs } from "@/db/schema";
import { auth, hasPermissions } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { slugifyTitle } from "@/lib/utils";
import {
  type DeleteBlogPostInput,
  deleteBlogPostSchema,
  type SaveBlogPostInput,
  saveBlogPostSchema,
  type ToggleBlogPublishedInput,
  toggleBlogPublishedSchema,
  type UpdateBlogMetadataInput,
  updateBlogMetadataSchema,
} from "@/types/schemas/blog";

type ActionResult<T = undefined> =
  | { success: true; data: T }
  | { success: false; error: string };

async function getUncachedSession() {
  return await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
}

async function generateUniqueSlug(
  title: string,
  excludeBlogId?: string,
): Promise<string> {
  const baseSlug = slugifyTitle(title);
  let candidate = baseSlug;

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const existing = await db.query.blogs.findFirst({
      where: { slug: candidate },
      columns: { id: true },
    });

    if (!existing || existing.id === excludeBlogId) {
      return candidate;
    }

    candidate = `${baseSlug}_${suffix}`;
  }

  return `${baseSlug}_${Date.now()}`;
}

function invalidateBlogCaches(slugs: string[]) {
  updateTag("blogs");
  revalidatePath("/admin/blog");
  revalidatePath("/blog");

  const uniqueSlugs = new Set(slugs.filter(Boolean));
  for (const slug of uniqueSlugs) {
    updateTag(`blog-${slug}`);
    revalidatePath(`/blog/${slug}`);
  }
}

export async function saveBlogPost(
  input: SaveBlogPostInput,
): Promise<ActionResult<{ id: string; slug: string; published: boolean }>> {
  const session = await getUncachedSession();
  const isUpdate = Boolean(input?.id);

  await hasPermissions(session, {
    blog_posts: [isUpdate ? "manage" : "create"],
  });

  if (!session) {
    return { success: false, error: "Unauthorized." };
  }

  const parsed = saveBlogPostSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid blog post data.",
    };
  }

  const { id, title, description, thumbnail, content, published } = parsed.data;
  const currentUserId = session.session.userId;

  if (id) {
    const existing = await db.query.blogs.findFirst({
      where: { id },
      columns: {
        id: true,
        slug: true,
        title: true,
        authorId: true,
        lastEditorId: true,
      },
    });

    if (!existing) {
      return { success: false, error: "Blog post not found." };
    }

    const nextSlug =
      existing.title === title
        ? existing.slug
        : await generateUniqueSlug(title, existing.id);

    const nextLastEditorId =
      existing.authorId === currentUserId
        ? existing.lastEditorId
        : currentUserId;

    await db
      .update(blogs)
      .set({
        title,
        slug: nextSlug,
        description,
        thumbnail: thumbnail ?? null,
        content,
        published,
        lastEditorId: nextLastEditorId,
        updatedAt: new Date(),
      })
      .where(eq(blogs.id, existing.id));

    invalidateBlogCaches([existing.slug, nextSlug]);

    return {
      success: true,
      data: { id: existing.id, slug: nextSlug, published },
    };
  }

  const slug = await generateUniqueSlug(title);

  const [created] = await db
    .insert(blogs)
    .values({
      title,
      slug,
      description,
      thumbnail: thumbnail ?? null,
      content,
      published,
      authorId: currentUserId,
    })
    .returning({ id: blogs.id, slug: blogs.slug, published: blogs.published });

  invalidateBlogCaches([created.slug]);

  return {
    success: true,
    data: created,
  };
}

export async function updateBlogMetadata(
  input: UpdateBlogMetadataInput,
): Promise<ActionResult<{ id: string; slug: string }>> {
  const session = await getUncachedSession();
  await hasPermissions(session, { blog_posts: ["manage"] });

  if (!session) {
    return { success: false, error: "Unauthorized." };
  }

  const parsed = updateBlogMetadataSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid metadata.",
    };
  }

  const { id, title, description, thumbnail } = parsed.data;
  const currentUserId = session.session.userId;

  const existing = await db.query.blogs.findFirst({
    where: { id },
    columns: {
      id: true,
      slug: true,
      title: true,
      authorId: true,
      lastEditorId: true,
    },
  });

  if (!existing) {
    return { success: false, error: "Blog post not found." };
  }

  const nextSlug =
    existing.title === title
      ? existing.slug
      : await generateUniqueSlug(title, existing.id);

  const nextLastEditorId =
    existing.authorId === currentUserId ? existing.lastEditorId : currentUserId;

  await db
    .update(blogs)
    .set({
      title,
      slug: nextSlug,
      description,
      thumbnail: thumbnail ?? null,
      lastEditorId: nextLastEditorId,
      updatedAt: new Date(),
    })
    .where(eq(blogs.id, existing.id));

  invalidateBlogCaches([existing.slug, nextSlug]);

  return {
    success: true,
    data: { id: existing.id, slug: nextSlug },
  };
}

export async function toggleBlogPublished(
  input: ToggleBlogPublishedInput,
): Promise<ActionResult<{ id: string; slug: string; published: boolean }>> {
  const session = await getUncachedSession();
  await hasPermissions(session, { blog_posts: ["manage"] });

  if (!session) {
    return { success: false, error: "Unauthorized." };
  }

  const parsed = toggleBlogPublishedSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid request.",
    };
  }

  const { id, published } = parsed.data;
  const currentUserId = session.session.userId;

  const existing = await db.query.blogs.findFirst({
    where: { id },
    columns: { id: true, slug: true, authorId: true, lastEditorId: true },
  });

  if (!existing) {
    return { success: false, error: "Blog post not found." };
  }

  const nextLastEditorId =
    existing.authorId === currentUserId ? existing.lastEditorId : currentUserId;

  await db
    .update(blogs)
    .set({
      published,
      lastEditorId: nextLastEditorId,
      updatedAt: new Date(),
    })
    .where(eq(blogs.id, existing.id));

  invalidateBlogCaches([existing.slug]);

  return {
    success: true,
    data: { id: existing.id, slug: existing.slug, published },
  };
}

export async function deleteBlogPost(
  input: DeleteBlogPostInput,
): Promise<ActionResult<{ id: string }>> {
  const session = await getUncachedSession();
  await hasPermissions(session, { blog_posts: ["delete"] });

  const parsed = deleteBlogPostSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid request.",
    };
  }

  const { id } = parsed.data;

  const existing = await db.query.blogs.findFirst({
    where: { id },
    columns: { id: true, slug: true },
  });

  if (!existing) {
    return { success: false, error: "Blog post not found." };
  }

  await db.delete(blogs).where(eq(blogs.id, existing.id));

  invalidateBlogCaches([existing.slug]);

  return {
    success: true,
    data: { id: existing.id },
  };
}
