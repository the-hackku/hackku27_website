"use client";

import {
  FilePenLineIcon,
  GlobeIcon,
  MoreHorizontal,
  PencilIcon,
  PlusIcon,
  Share2Icon,
  Trash2Icon,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteBlogPost, toggleBlogPublished } from "@/app/actions/blog";
import { BlogPagination } from "@/components/blog/BlogPagination";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  AdminBlogRow,
  BlogCapabilities,
  BlogMetadataTarget,
} from "@/types/schemas/blog";

interface BlogListTableProps {
  blogs: AdminBlogRow[];
  capabilities: BlogCapabilities;
}

const BlogMetadataDialog = dynamic(() =>
  import("@/components/admin/blog/BlogMetadataDialog").then(
    (mod) => mod.BlogMetadataDialog,
  ),
);

const ShareBlogDialog = dynamic(() =>
  import("@/components/blog/ShareBlogDialog").then(
    (mod) => mod.ShareBlogDialog,
  ),
);

const ADMIN_POSTS_PER_PAGE = 10;

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function BlogListTable({ blogs, capabilities }: BlogListTableProps) {
  const router = useRouter();
  const [currentPage, setCurrentPage] = useState(1);
  const [editingBlog, setEditingBlog] = useState<BlogMetadataTarget | null>(
    null,
  );
  const [sharingBlog, setSharingBlog] = useState<AdminBlogRow | null>(null);
  const [deletingBlog, setDeletingBlog] = useState<AdminBlogRow | null>(null);
  const [isPending, startTransition] = useTransition();

  const totalPages = Math.max(
    1,
    Math.ceil(blogs.length / ADMIN_POSTS_PER_PAGE),
  );
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * ADMIN_POSTS_PER_PAGE;
  const visibleBlogs = blogs.slice(
    startIndex,
    startIndex + ADMIN_POSTS_PER_PAGE,
  );

  function handleTogglePublish(blog: AdminBlogRow) {
    startTransition(async () => {
      const result = await toggleBlogPublished({
        id: blog.id,
        published: !blog.published,
      });

      if (!result.success) {
        toast.error(result.error);
        return;
      }

      toast.success(
        result.data.published
          ? `Published "${blog.title}".`
          : `Unpublished "${blog.title}".`,
      );
      router.refresh();
    });
  }

  function handleConfirmDelete() {
    if (!deletingBlog) {
      return;
    }
    const target = deletingBlog;

    startTransition(async () => {
      const result = await deleteBlogPost({ id: target.id });

      if (!result.success) {
        toast.error(result.error);
        return;
      }

      toast.success(`Deleted "${target.title}".`);
      setDeletingBlog(null);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="font-bold text-2xl tracking-tight">Blog Posts</h1>
          <p className="text-muted-foreground text-sm">
            Create, edit, publish, and manage HackKU announcements and articles.
          </p>
        </div>

        {capabilities.canCreate ? (
          <Button
            nativeButton={false}
            render={<Link href="/admin/blog/editor" prefetch={false} />}>
            <PlusIcon data-icon="inline-start" />
            New Post
          </Button>
        ) : (
          <Button disabled>
            <PlusIcon data-icon="inline-start" />
            New Post
          </Button>
        )}
      </div>

      {blogs.length === 0 ? (
        <Empty className="border bg-card py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FilePenLineIcon />
            </EmptyMedia>
            <EmptyTitle>No blog posts yet</EmptyTitle>
            <EmptyDescription>
              Create your first announcement or article to share updates with
              hackers.
            </EmptyDescription>
          </EmptyHeader>
          {capabilities.canCreate ? (
            <EmptyContent>
              <Button
                nativeButton={false}
                render={<Link href="/admin/blog/editor" prefetch={false} />}>
                <PlusIcon data-icon="inline-start" />
                Create your first post
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <Card className="py-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Title</TableHead>
                <TableHead className="hidden md:table-cell">Author</TableHead>
                <TableHead className="hidden lg:table-cell">Created</TableHead>
                <TableHead className="hidden sm:table-cell">Modified</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-14 text-right">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleBlogs.map((blog) => (
                <TableRow
                  key={blog.id}
                  className={
                    capabilities.canManage ? "cursor-pointer" : undefined
                  }
                  onClick={() => {
                    if (capabilities.canManage) {
                      router.push(`/admin/blog/editor?id=${blog.id}`);
                    }
                  }}>
                  <TableCell className="max-w-[180px] font-medium sm:max-w-xs">
                    <Link
                      href={`/admin/blog/editor?id=${blog.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!capabilities.canManage) {
                          e.preventDefault();
                        }
                      }}
                      className="block truncate hover:underline">
                      {blog.title}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">
                    {blog.authorName}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-muted-foreground text-xs tabular-nums lg:table-cell">
                    {dateFormatter.format(new Date(blog.createdAt))}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-muted-foreground text-xs tabular-nums sm:table-cell">
                    {dateFormatter.format(new Date(blog.updatedAt))}
                  </TableCell>
                  <TableCell>
                    {blog.published ? (
                      <Badge variant="default">
                        <GlobeIcon data-icon="inline-start" />
                        Published
                      </Badge>
                    ) : (
                      <Badge variant="secondary">
                        <FilePenLineIcon data-icon="inline-start" />
                        Draft
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell
                    className="text-right"
                    onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            disabled={isPending}
                            aria-label={`Actions for ${blog.title}`}
                          />
                        }>
                        <MoreHorizontal />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-44">
                        <DropdownMenuGroup>
                          <DropdownMenuItem
                            disabled={!capabilities.canManage}
                            onClick={() =>
                              setEditingBlog({
                                id: blog.id,
                                title: blog.title,
                                description: blog.description,
                                thumbnail: blog.thumbnail,
                              })
                            }>
                            <PencilIcon />
                            Modify
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={!capabilities.canManage || isPending}
                            onClick={() => handleTogglePublish(blog)}>
                            {blog.published ? (
                              <>
                                <FilePenLineIcon />
                                Unpublish
                              </>
                            ) : (
                              <>
                                <GlobeIcon />
                                Publish
                              </>
                            )}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => setSharingBlog(blog)}>
                            <Share2Icon />
                            Share &amp; QR Code
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={!capabilities.canDelete}
                            onClick={() => setDeletingBlog(blog)}>
                            <Trash2Icon />
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {totalPages > 1 ? (
        <div className="flex flex-col items-center justify-between gap-3 sm:flex-row">
          <p className="text-muted-foreground text-xs tabular-nums">
            Showing {startIndex + 1}–
            {Math.min(startIndex + ADMIN_POSTS_PER_PAGE, blogs.length)} of{" "}
            {blogs.length} posts
          </p>
          <BlogPagination
            currentPage={safePage}
            totalPages={totalPages}
            onPageChange={setCurrentPage}
            className="mx-0 w-auto"
          />
        </div>
      ) : null}

      {editingBlog ? (
        <BlogMetadataDialog
          blog={editingBlog}
          open={Boolean(editingBlog)}
          onOpenChange={(open) => {
            if (!open) {
              setEditingBlog(null);
            }
          }}
        />
      ) : null}

      {sharingBlog ? (
        <ShareBlogDialog
          slug={sharingBlog.slug}
          title={sharingBlog.title}
          published={sharingBlog.published}
          showQrCode
          showTriggerButton={false}
          open={Boolean(sharingBlog)}
          onOpenChange={(open) => {
            if (!open) {
              setSharingBlog(null);
            }
          }}
        />
      ) : null}

      <AlertDialog
        open={Boolean(deletingBlog)}
        onOpenChange={(open) => {
          if (!open) {
            setDeletingBlog(null);
          }
        }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete blog post?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete &ldquo;{deletingBlog?.title}&rdquo;.
              This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isPending}
              onClick={handleConfirmDelete}>
              {isPending ? <Spinner data-icon="inline-start" /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
