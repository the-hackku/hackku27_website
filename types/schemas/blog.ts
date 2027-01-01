import { z } from "zod";

const MAX_BLOG_CONTENT_BYTES = 1_000_000; // 1 MB
const MAX_SLATE_DEPTH = 32;

function isValidSlateNode(node: unknown, depth = 0): boolean {
  if (depth > MAX_SLATE_DEPTH || !node || typeof node !== "object") {
    return false;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.text === "string") {
    return true;
  }
  if (
    typeof record.type === "string" &&
    Array.isArray(record.children) &&
    record.children.length > 0
  ) {
    return record.children.every((child) => isValidSlateNode(child, depth + 1));
  }
  return false;
}

function isValidSlateElement(node: Record<string, unknown>): boolean {
  return (
    typeof node.type === "string" &&
    Array.isArray(node.children) &&
    node.children.length > 0 &&
    node.children.every((child) => isValidSlateNode(child, 1))
  );
}

function checkAllowedStorageUrl(value: string): boolean {
  if (
    process.env.NODE_ENV === "development" &&
    value.startsWith("/uploads/") &&
    !value.includes("..")
  ) {
    return true;
  }

  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.endsWith(".blob.vercel-storage.com")
    );
  } catch {
    return false;
  }
}

const optionalThumbnailSchema = z
  .string()
  .trim()
  .refine(
    (val) => {
      if (val === "") {
        return true;
      }
      return checkAllowedStorageUrl(val);
    },
    { message: "Thumbnail must be an uploaded storage URL" },
  )
  .nullable()
  .optional()
  .transform((val) => (val === "" ? null : val));

export const isAllowedStorageUrl = checkAllowedStorageUrl;

export const saveBlogPostSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z
    .string()
    .trim()
    .min(1, "Title is required")
    .max(200, "Title must be 200 characters or fewer"),
  description: z
    .string()
    .trim()
    .max(1000, "Description must be 1000 characters or fewer")
    .default(""),
  thumbnail: optionalThumbnailSchema,
  content: z
    .array(z.record(z.string(), z.unknown()))
    .min(1, "Blog content cannot be empty")
    .refine((val) => val.every((node) => isValidSlateElement(node)), {
      message: "Blog content contains malformed editor nodes",
    })
    .refine(
      (val) =>
        new TextEncoder().encode(JSON.stringify(val)).byteLength <=
        MAX_BLOG_CONTENT_BYTES,
      { message: "Blog content exceeds the 1MB size limit" },
    ),
  published: z.boolean().default(false),
});

export const updateBlogMetadataSchema = z.object({
  id: z.string().trim().min(1, "Blog ID is required"),
  title: z
    .string()
    .trim()
    .min(1, "Title is required")
    .max(200, "Title must be 200 characters or fewer"),
  description: z
    .string()
    .trim()
    .max(1000, "Description must be 1000 characters or fewer")
    .default(""),
  thumbnail: optionalThumbnailSchema,
});

export const toggleBlogPublishedSchema = z.object({
  id: z.string().trim().min(1, "Blog ID is required"),
  published: z.boolean(),
});

export const deleteBlogPostSchema = z.object({
  id: z.string().trim().min(1, "Blog ID is required"),
});

export type SaveBlogPostInput = z.infer<typeof saveBlogPostSchema>;
export type UpdateBlogMetadataInput = z.infer<typeof updateBlogMetadataSchema>;
export type ToggleBlogPublishedInput = z.infer<
  typeof toggleBlogPublishedSchema
>;
export type DeleteBlogPostInput = z.infer<typeof deleteBlogPostSchema>;

export interface BlogCapabilities {
  canCreate: boolean;
  canManage: boolean;
  canDelete: boolean;
}

export interface AdminBlogRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  thumbnail: string | null;
  published: boolean;
  authorName: string;
  createdAt: string;
  updatedAt: string;
}

export interface BlogMetadataTarget {
  id: string;
  title: string;
  description: string;
  thumbnail: string | null;
}

export interface InitialBlogEditorData {
  id: string;
  slug: string;
  title: string;
  description: string;
  thumbnail: string | null;
  content: unknown[];
  published: boolean;
  authorName?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface PublicBlogCardItem {
  id: string;
  slug: string;
  title: string;
  description: string;
  thumbnail: string | null;
  createdAt: Date;
  author: {
    name: string;
  } | null;
}
