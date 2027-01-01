import { beforeEach, describe, expect, mock, test } from "bun:test";
import { saveBlogPostSchema } from "@/types/schemas/blog";

const mockHeaders = mock(async () => new Headers());
const mockRevalidatePath = mock(() => {});
const mockUpdateTag = mock(() => {});
const mockGetSession = mock(
  async (): Promise<{ session: { userId: string } } | null> => ({
    session: { userId: "user-1" },
  }),
);
const mockHasPermissions = mock(async () => true);
const mockDel = mock(async (_url: string) => {});

const mockFindFirst = mock(async (): Promise<Record<string, unknown> | null> => null);
const mockSelectWhere = mock(async (): Promise<{ id: string; slug: string }[]> => []);
const mockSelectFrom = mock(() => ({ where: mockSelectWhere }));
const mockSelect = mock(() => ({ from: mockSelectFrom }));

const mockInsertReturning = mock(async () => [
  { id: "blog-1", slug: "hello_world", published: false },
]);
const mockInsertValues = mock(() => ({ returning: mockInsertReturning }));
const mockInsert = mock(() => ({ values: mockInsertValues }));

const mockUpdateWhere = mock(async () => []);
const mockUpdateSet = mock(() => ({ where: mockUpdateWhere }));
const mockUpdate = mock(() => ({ set: mockUpdateSet }));

const mockDeleteWhere = mock(async () => []);
const mockDelete = mock(() => ({ where: mockDeleteWhere }));

mock.module("next/headers", () => ({
  headers: mockHeaders,
}));

mock.module("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
  updateTag: mockUpdateTag,
}));

mock.module("@/lib/auth/auth", () => ({
  auth: {
    api: {
      getSession: mockGetSession,
    },
  },
  hasPermissions: mockHasPermissions,
}));

mock.module("@/lib/storage", () => ({
  del: mockDel,
}));

mock.module("@/lib/db", () => ({
  db: {
    query: {
      blogs: {
        findFirst: mockFindFirst,
      },
    },
    select: mockSelect,
    insert: mockInsert,
    update: mockUpdate,
    delete: mockDelete,
  },
}));

const {
  deleteBlogPost,
  saveBlogPost,
  toggleBlogPublished,
  updateBlogMetadata,
} = await import("@/app/actions/blog");

const VALID_CONTENT = [{ type: "p", children: [{ text: "Hello world" }] }];
const BLOB_URL =
  "https://abc123.public.blob.vercel-storage.com/blog/cover-123.png";

describe("blog schemas", () => {
  test("accepts valid Slate content and Vercel Blob thumbnail URLs", () => {
    const result = saveBlogPostSchema.safeParse({
      title: "Valid Post",
      description: "Summary",
      thumbnail: BLOB_URL,
      content: VALID_CONTENT,
      published: false,
    });
    expect(result.success).toBe(true);
  });

  test("rejects malformed Slate nodes without valid children", () => {
    const missingChildren = saveBlogPostSchema.safeParse({
      title: "Broken Post",
      content: [{ type: "p" }],
      published: false,
    });
    expect(missingChildren.success).toBe(false);

    const emptyChildren = saveBlogPostSchema.safeParse({
      title: "Broken Post",
      content: [{ type: "p", children: [] }],
      published: false,
    });
    expect(emptyChildren.success).toBe(false);
  });

  test("rejects disallowed external thumbnail URLs", () => {
    const result = saveBlogPostSchema.safeParse({
      title: "Post",
      thumbnail: "https://evil.example.com/image.png",
      content: VALID_CONTENT,
      published: false,
    });
    expect(result.success).toBe(false);
  });
});

describe("app/actions/blog", () => {
  beforeEach(() => {
    mockRevalidatePath.mockClear();
    mockUpdateTag.mockClear();
    mockGetSession.mockReset();
    mockGetSession.mockImplementation(async () => ({
      session: { userId: "user-1" },
    }));
    mockHasPermissions.mockReset();
    mockHasPermissions.mockImplementation(async () => true);
    mockDel.mockClear();
    mockFindFirst.mockReset();
    mockFindFirst.mockImplementation(async () => null);
    mockSelectWhere.mockReset();
    mockSelectWhere.mockImplementation(async () => []);
    mockInsertReturning.mockReset();
    mockInsertReturning.mockImplementation(async () => [
      { id: "blog-1", slug: "hello_world", published: false },
    ]);
    mockInsertValues.mockClear();
    mockUpdateWhere.mockReset();
    mockUpdateWhere.mockImplementation(async () => []);
    mockUpdateSet.mockClear();
    mockDeleteWhere.mockReset();
    mockDeleteWhere.mockImplementation(async () => []);
  });

  describe("saveBlogPost", () => {
    test("rejects creating a new post directly as published", async () => {
      const result = await saveBlogPost({
        title: "New Post",
        description: "Desc",
        thumbnail: null,
        content: VALID_CONTENT,
        published: true,
      });

      expect(result).toEqual({
        success: false,
        error: "Please save the post as a draft before publishing.",
      });
      expect(mockInsertValues).not.toHaveBeenCalled();
    });

    test("creates a new draft post with unique slug suffix on collision and invalidates caches", async () => {
      mockSelectWhere.mockImplementation(async () => [
        { id: "other-blog", slug: "hello_world" },
      ]);
      mockInsertReturning.mockImplementation(async () => [
        { id: "blog-2", slug: "hello_world_2", published: false },
      ]);

      const result = await saveBlogPost({
        title: "Hello World",
        description: "Summary",
        thumbnail: BLOB_URL,
        content: VALID_CONTENT,
        published: false,
      });

      expect(result).toEqual({
        success: true,
        data: { id: "blog-2", slug: "hello_world_2", published: false },
      });
      expect(mockHasPermissions).toHaveBeenCalledWith(
        { session: { userId: "user-1" } },
        { blog_posts: ["create"] },
      );
      expect(mockInsertValues).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Hello World",
          slug: "hello_world_2",
          published: false,
          authorId: "user-1",
        }),
      );
      expect(mockUpdateTag).toHaveBeenCalledWith("blogs");
      expect(mockUpdateTag).toHaveBeenCalledWith("blog-hello_world_2");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/admin/blog");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog/hello_world_2");
    });

    test("retries insert on Postgres 23505 unique slug violation", async () => {
      let attempts = 0;
      mockInsertReturning.mockImplementation(async () => {
        attempts += 1;
        if (attempts === 1) {
          throw { code: "23505" };
        }
        return [{ id: "blog-3", slug: "hello_world_3", published: false }];
      });

      const result = await saveBlogPost({
        title: "Hello World",
        description: "",
        thumbnail: null,
        content: VALID_CONTENT,
        published: false,
      });

      expect(attempts).toBe(2);
      expect(result).toEqual({
        success: true,
        data: { id: "blog-3", slug: "hello_world_3", published: false },
      });
    });

    test("updates an existing post, tracks lastEditorId for different editor, and invalidates old + new slugs", async () => {
      mockFindFirst.mockImplementation(async () => ({
        id: "blog-1",
        slug: "old_title",
        title: "Old Title",
        authorId: "author-original",
        lastEditorId: null,
      }));

      const result = await saveBlogPost({
        id: "blog-1",
        title: "New Title",
        description: "Updated",
        thumbnail: null,
        content: VALID_CONTENT,
        published: true,
      });

      expect(result).toEqual({
        success: true,
        data: { id: "blog-1", slug: "new_title", published: true },
      });
      expect(mockHasPermissions).toHaveBeenCalledWith(
        { session: { userId: "user-1" } },
        { blog_posts: ["manage"] },
      );
      expect(mockUpdateSet).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "New Title",
          slug: "new_title",
          published: true,
          lastEditorId: "user-1",
        }),
      );
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog/old_title");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog/new_title");
    });

    test("returns error when updating a non-existent post", async () => {
      const result = await saveBlogPost({
        id: "missing-id",
        title: "Title",
        description: "",
        thumbnail: null,
        content: VALID_CONTENT,
        published: false,
      });

      expect(result).toEqual({
        success: false,
        error: "Blog post not found.",
      });
    });
  });

  describe("updateBlogMetadata", () => {
    test("updates metadata and revalidates old and new slugs", async () => {
      mockFindFirst.mockImplementation(async () => ({
        id: "blog-1",
        slug: "initial_slug",
        title: "Initial Slug",
        authorId: "user-1",
        lastEditorId: null,
      }));

      const result = await updateBlogMetadata({
        id: "blog-1",
        title: "Renamed Post",
        description: "New summary",
        thumbnail: BLOB_URL,
      });

      expect(result).toEqual({
        success: true,
        data: { id: "blog-1", slug: "renamed_post" },
      });
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog/initial_slug");
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog/renamed_post");
    });
  });

  describe("toggleBlogPublished", () => {
    test("toggles published status and invalidates post cache", async () => {
      mockFindFirst.mockImplementation(async () => ({
        id: "blog-1",
        slug: "my_post",
        authorId: "author-1",
        lastEditorId: null,
      }));

      const result = await toggleBlogPublished({
        id: "blog-1",
        published: true,
      });

      expect(result).toEqual({
        success: true,
        data: { id: "blog-1", slug: "my_post", published: true },
      });
      expect(mockUpdateSet).toHaveBeenCalledWith(
        expect.objectContaining({
          published: true,
          lastEditorId: "user-1",
        }),
      );
      expect(mockUpdateTag).toHaveBeenCalledWith("blog-my_post");
    });
  });

  describe("deleteBlogPost", () => {
    test("deletes post and removes thumbnail and embedded storage URLs", async () => {
      const embeddedBlob =
        "https://abc123.public.blob.vercel-storage.com/blog/inline-1.png";
      mockFindFirst.mockImplementation(async () => ({
        id: "blog-1",
        slug: "to_delete",
        thumbnail: BLOB_URL,
        content: [
          {
            type: "img",
            url: embeddedBlob,
            children: [{ text: "" }],
          },
          {
            type: "img",
            url: "https://external.example.com/not-deleted.png",
            children: [{ text: "" }],
          },
        ],
      }));

      const result = await deleteBlogPost({ id: "blog-1" });

      expect(result).toEqual({ success: true, data: { id: "blog-1" } });
      expect(mockDel).toHaveBeenCalledTimes(2);
      expect(mockDel).toHaveBeenCalledWith(BLOB_URL);
      expect(mockDel).toHaveBeenCalledWith(embeddedBlob);
      expect(mockRevalidatePath).toHaveBeenCalledWith("/blog/to_delete");
    });
  });
});
