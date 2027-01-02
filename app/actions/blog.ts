"use server";

import { eq, like } from "drizzle-orm";
import { revalidatePath, updateTag } from "next/cache";
import { getTranslations } from "next-intl/server";
import { blogs } from "@/db/schema";
import { getAuthorizedSession } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { getValidationErrorMap } from "@/lib/i18n-validation";
import { del } from "@/lib/storage";
import { slugifyTitle } from "@/lib/utils";
import {
  type DeleteBlogPostInput,
  deleteBlogPostSchema,
  isAllowedStorageUrl,
  type SaveBlogPostInput,
  saveBlogPostSchema,
  type ToggleBlogPublishedInput,
  toggleBlogPublishedSchema,
  type UpdateBlogMetadataInput,
  updateBlogMetadataSchema,
} from "@/types/schemas/blog";

type ActionResult<T = undefined> =
  { success: true; data: T } | { success: false; error: string };

const LIKE_ESCAPE_REGEX = /[%_\\]/g;
const MAX_SLUG_RETRY_ATTEMPTS = 5;

function isUniqueViolationError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: string; cause?: { code?: string } };
  return err.code === "23505" || err.cause?.code === "23505";
}

function collectStorageUrlsFromContent(nodes: unknown, urls: Set<string>) {
  if (!Array.isArray(nodes)) {
    return;
  }

  for (const item of nodes) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.url === "string" && isAllowedStorageUrl(record.url)) {
      urls.add(record.url);
    }
    if (Array.isArray(record.children)) {
      collectStorageUrlsFromContent(record.children, urls);
    }
  }
}

async function generateUniqueSlug(
  title: string,
  excludeBlogId?: string,
  minSuffix = 2,
): Promise<string> {
  const baseSlug = slugifyTitle(title);
  const escapedBase = baseSlug.replace(LIKE_ESCAPE_REGEX, "\\$&");

  const existingRows = await db
    .select({ id: blogs.id, slug: blogs.slug })
    .from(blogs)
    .where(like(blogs.slug, `${escapedBase}%`));

  const takenSlugs = new Set<string>();
  for (const row of existingRows) {
    if (row.id !== excludeBlogId) {
      takenSlugs.add(row.slug);
    }
  }

  if (minSuffix <= 2 && !takenSlugs.has(baseSlug)) {
    return baseSlug;
  }

  for (let suffix = minSuffix; suffix < 10_000; suffix += 1) {
    const candidate = `${baseSlug}_${suffix}`;
    if (!takenSlugs.has(candidate)) {
      return candidate;
    }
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
  const isUpdate = Boolean(input?.id);
  const session = await getAuthorizedSession(
    { skipCache: true },
    { blog_posts: [isUpdate ? "manage" : "create"] },
  );

  const [t, validationErrorMap] = await Promise.all([
    getTranslations("blog"),
    getValidationErrorMap(),
  ]);

  const parsed = saveBlogPostSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("errors.invalidPostData"),
    };
  }

  const { id, title, description, thumbnail, content, published } = parsed.data;
  const currentUserId = session.session.userId;

  if (!id && published) {
    return {
      success: false,
      error: t("errors.saveDraftBeforePublishing"),
    };
  }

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
      return { success: false, error: t("errors.postNotFound") };
    }

    const nextLastEditorId =
      existing.authorId === currentUserId
        ? existing.lastEditorId
        : currentUserId;

    let nextSlug = existing.slug;

    for (let attempt = 0; attempt < MAX_SLUG_RETRY_ATTEMPTS; attempt += 1) {
      nextSlug =
        existing.title === title && attempt === 0
          ? existing.slug
          : await generateUniqueSlug(title, existing.id, attempt + 2);

      try {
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
        break;
      } catch (error) {
        if (
          isUniqueViolationError(error) &&
          attempt < MAX_SLUG_RETRY_ATTEMPTS - 1
        ) {
          continue;
        }
        throw error;
      }
    }

    invalidateBlogCaches([existing.slug, nextSlug]);

    return {
      success: true,
      data: { id: existing.id, slug: nextSlug, published },
    };
  }

  for (let attempt = 0; attempt < MAX_SLUG_RETRY_ATTEMPTS; attempt += 1) {
    const slug = await generateUniqueSlug(title, undefined, attempt + 2);

    try {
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
        .returning({
          id: blogs.id,
          slug: blogs.slug,
          published: blogs.published,
        });

      invalidateBlogCaches([created.slug]);

      return {
        success: true,
        data: created,
      };
    } catch (error) {
      if (
        isUniqueViolationError(error) &&
        attempt < MAX_SLUG_RETRY_ATTEMPTS - 1
      ) {
        continue;
      }
      throw error;
    }
  }

  return { success: false, error: t("errors.slugAllocationFailed") };
}

export async function updateBlogMetadata(
  input: UpdateBlogMetadataInput,
): Promise<ActionResult<{ id: string; slug: string }>> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { blog_posts: ["manage"] },
  );
  const [t, validationErrorMap] = await Promise.all([
    getTranslations("blog"),
    getValidationErrorMap(),
  ]);

  const parsed = updateBlogMetadataSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("errors.invalidMetadata"),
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
    return { success: false, error: t("errors.postNotFound") };
  }

  const nextLastEditorId =
    existing.authorId === currentUserId ? existing.lastEditorId : currentUserId;

  let nextSlug = existing.slug;

  for (let attempt = 0; attempt < MAX_SLUG_RETRY_ATTEMPTS; attempt += 1) {
    nextSlug =
      existing.title === title && attempt === 0
        ? existing.slug
        : await generateUniqueSlug(title, existing.id, attempt + 2);

    try {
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
      break;
    } catch (error) {
      if (
        isUniqueViolationError(error) &&
        attempt < MAX_SLUG_RETRY_ATTEMPTS - 1
      ) {
        continue;
      }
      throw error;
    }
  }

  invalidateBlogCaches([existing.slug, nextSlug]);

  return {
    success: true,
    data: { id: existing.id, slug: nextSlug },
  };
}

export async function toggleBlogPublished(
  input: ToggleBlogPublishedInput,
): Promise<ActionResult<{ id: string; slug: string; published: boolean }>> {
  const session = await getAuthorizedSession(
    { skipCache: true },
    { blog_posts: ["manage"] },
  );

  const [t, validationErrorMap] = await Promise.all([
    getTranslations("blog"),
    getValidationErrorMap(),
  ]);

  const parsed = toggleBlogPublishedSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("errors.invalidRequest"),
    };
  }

  const { id, published } = parsed.data;
  const currentUserId = session.session.userId;

  const existing = await db.query.blogs.findFirst({
    where: { id },
    columns: { id: true, slug: true, authorId: true, lastEditorId: true },
  });

  if (!existing) {
    return { success: false, error: t("errors.postNotFound") };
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
  await getAuthorizedSession({ skipCache: true }, { blog_posts: ["delete"] });

  const [t, validationErrorMap] = await Promise.all([
    getTranslations("blog"),
    getValidationErrorMap(),
  ]);

  const parsed = deleteBlogPostSchema.safeParse(input, {
    error: validationErrorMap,
  });
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? t("errors.invalidRequest"),
    };
  }

  const { id } = parsed.data;

  const existing = await db.query.blogs.findFirst({
    where: { id },
    columns: { id: true, slug: true, thumbnail: true, content: true },
  });

  if (!existing) {
    return { success: false, error: t("errors.postNotFound") };
  }

  const urlsToDelete = new Set<string>();
  if (existing.thumbnail && isAllowedStorageUrl(existing.thumbnail)) {
    urlsToDelete.add(existing.thumbnail);
  }
  collectStorageUrlsFromContent(existing.content, urlsToDelete);

  await db.delete(blogs).where(eq(blogs.id, existing.id));

  if (urlsToDelete.size > 0) {
    await Promise.allSettled([...urlsToDelete].map((url) => del(url)));
  }

  invalidateBlogCaches([existing.slug]);

  return {
    success: true,
    data: { id: existing.id },
  };
}
