import { z } from "zod";

const optionalThumbnailSchema = z
  .string()
  .trim()
  .refine(
    (val) => {
      if (val === "" || val.startsWith("/uploads/")) {
        return true;
      }
      return z.string().url().safeParse(val).success;
    },
    { message: "Thumbnail must be a valid URL" },
  )
  .nullable()
  .optional()
  .transform((val) => (val === "" ? null : val));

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
    .min(1, "Blog content cannot be empty"),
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
