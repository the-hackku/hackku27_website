"use client";

import {
  ArrowLeftIcon,
  CheckIcon,
  CircleDotIcon,
  ExternalLinkIcon,
  EyeIcon,
  FilePenLineIcon,
  GlobeIcon,
  PencilIcon,
  SaveIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { normalizeStaticValue, type Value } from "platejs";
import {
  Activity,
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { saveBlogPost } from "@/app/actions/blog";
import { ThumbnailUploader } from "@/components/admin/blog/ThumbnailUploader";
import { ShareBlogDialog } from "@/components/blog/ShareBlogDialog";
import { PlateEditor } from "@/components/editor/plate-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { slugifyTitle } from "@/lib/utils";
import type { InitialBlogEditorData } from "@/types/schemas/blog";

const BlogPostView = dynamic(
  () =>
    import("@/components/blog/BlogPostView").then((mod) => mod.BlogPostView),
  {
    loading: () => (
      <div className="container mx-auto max-w-6xl px-4 py-6 sm:py-10">
        <Skeleton className="mb-6 h-8 w-28" />
        <div className="flex flex-col gap-4">
          <Skeleton className="h-10 w-3/4" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="aspect-video w-full rounded-xl" />
        </div>
      </div>
    ),
  },
);

const MemoizedPlateEditor = memo(PlateEditor);

function createDefaultBlogValue(): Value {
  return normalizeStaticValue([
    {
      type: "p",
      children: [{ text: "" }],
    },
  ]);
}

interface BlogEditorWorkspaceProps {
  initialBlog?: InitialBlogEditorData | null;
  currentAuthorName?: string;
  canSave: boolean;
}

export function BlogEditorWorkspace({
  initialBlog,
  currentAuthorName = "HackKU Organizing Team",
  canSave,
}: BlogEditorWorkspaceProps) {
  const titleId = useId();
  const descriptionId = useId();
  const [blogId, setBlogId] = useState<string | undefined>(initialBlog?.id);
  const [slug, setSlug] = useState<string>(initialBlog?.slug ?? "");
  const [title, setTitle] = useState<string>(initialBlog?.title ?? "");
  const [description, setDescription] = useState<string>(
    initialBlog?.description ?? "",
  );
  const [thumbnail, setThumbnail] = useState<string | null>(
    initialBlog?.thumbnail ?? null,
  );
  const [published, setPublished] = useState<boolean>(
    initialBlog?.published ?? false,
  );
  const [createdAt] = useState<string>(
    () => initialBlog?.createdAt ?? new Date().toISOString(),
  );
  const [updatedAt, setUpdatedAt] = useState<string>(
    () => initialBlog?.updatedAt ?? new Date().toISOString(),
  );
  const [initialEditorValue] = useState<Value>(() =>
    initialBlog?.content && initialBlog.content.length > 0
      ? (initialBlog.content as Value)
      : createDefaultBlogValue(),
  );
  const contentRef = useRef<Value>(initialEditorValue);
  const lastSavedContentJsonRef = useRef<string | null>(null);
  if (lastSavedContentJsonRef.current === null) {
    lastSavedContentJsonRef.current = JSON.stringify(initialEditorValue);
  }
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const hasUnsavedChangesRef = useRef<boolean>(false);
  const [isPreview, setIsPreview] = useState(false);
  const [isPending, startTransition] = useTransition();

  const markUnsaved = useCallback(() => {
    if (!hasUnsavedChangesRef.current) {
      hasUnsavedChangesRef.current = true;
      setHasUnsavedChanges(true);
    }
  }, []);

  const handleEditorChange = useCallback((value: Value) => {
    contentRef.current = value;
    if (
      !hasUnsavedChangesRef.current &&
      JSON.stringify(value) !== lastSavedContentJsonRef.current
    ) {
      hasUnsavedChangesRef.current = true;
      setHasUnsavedChanges(true);
    }
  }, []);

  useEffect(() => {
    if (!hasUnsavedChanges) {
      return;
    }

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [hasUnsavedChanges]);

  const previewSlug = title.trim()
    ? slugifyTitle(title)
    : slug || "untitled_post";

  function handleSave(nextPublished?: boolean) {
    if (!title.trim()) {
      toast.error("Please enter a title before saving.");
      return;
    }

    const targetPublished = nextPublished ?? published;
    const isPublishToggle =
      nextPublished !== undefined && nextPublished !== published;

    startTransition(async () => {
      const result = await saveBlogPost({
        id: blogId,
        title: title.trim(),
        description: description.trim(),
        thumbnail,
        content: contentRef.current as Record<string, unknown>[],
        published: targetPublished,
      });

      if (!result.success) {
        toast.error(result.error);
        return;
      }

      const wasNew = !blogId;
      setBlogId(result.data.id);
      setSlug(result.data.slug);
      setPublished(result.data.published);
      setUpdatedAt(new Date().toISOString());
      lastSavedContentJsonRef.current = JSON.stringify(contentRef.current);
      hasUnsavedChangesRef.current = false;
      setHasUnsavedChanges(false);

      if (isPublishToggle) {
        toast.success(
          result.data.published
            ? "Blog post published."
            : "Blog post unpublished.",
        );
      } else {
        toast.success(wasNew ? "Blog post created." : "Blog post saved.");
      }

      if (wasNew) {
        window.history.replaceState(
          null,
          "",
          `/admin/blog/editor?id=${result.data.id}`,
        );
      }
    });
  }

  return (
    <div className="flex flex-col gap-6 pb-12">
      <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/95 px-4 py-3 backdrop-blur-xs">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            nativeButton={false}
            render={<Link href="/admin/blog" />}>
            <ArrowLeftIcon data-icon="inline-start" />
            All Posts
          </Button>
          {published ? (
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
          {hasUnsavedChanges || !blogId ? (
            <Badge variant="outline">
              <CircleDotIcon data-icon="inline-start" />
              Unsaved
            </Badge>
          ) : (
            <Badge variant="secondary">
              <CheckIcon data-icon="inline-start" />
              Saved
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {slug ? (
            <ShareBlogDialog
              slug={slug}
              title={title}
              published={published}
              showQrCode
            />
          ) : null}

          {published && slug ? (
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={<Link href={`/blog/${slug}`} target="_blank" />}>
              View Post
              <ExternalLinkIcon data-icon="inline-end" />
            </Button>
          ) : null}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIsPreview((prev) => !prev)}>
            {isPreview ? (
              <>
                <PencilIcon data-icon="inline-start" />
                Edit
              </>
            ) : (
              <>
                <EyeIcon data-icon="inline-start" />
                Preview
              </>
            )}
          </Button>

          <Button
            type="button"
            variant={published ? "outline" : "secondary"}
            size="sm"
            disabled={!(blogId && canSave) || isPending}
            onClick={() => handleSave(!published)}>
            {published ? (
              <>
                <FilePenLineIcon data-icon="inline-start" />
                Unpublish
              </>
            ) : (
              <>
                <GlobeIcon data-icon="inline-start" />
                Publish
              </>
            )}
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={!canSave || isPending}
            onClick={() => handleSave()}>
            {isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SaveIcon data-icon="inline-start" />
            )}
            {isPending ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>

      {isPreview ? (
        <BlogPostView
          isPreview
          post={{
            slug: previewSlug,
            title: title.trim() || "Untitled Post",
            description: description.trim(),
            thumbnail,
            content: contentRef.current,
            authorName: initialBlog?.authorName ?? currentAuthorName,
            createdAt,
            updatedAt,
          }}
        />
      ) : null}

      <Activity mode={isPreview ? "hidden" : "visible"}>
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Post Details</CardTitle>
              <CardDescription>
                Configure the title, summary, and cover thumbnail for this post.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor={titleId}>Title</FieldLabel>
                    <Input
                      id={titleId}
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value);
                        markUnsaved();
                      }}
                      maxLength={200}
                      disabled={!canSave || isPending}
                      placeholder="HackKU 2027 Registration Is Open!"
                    />
                    <FieldDescription>
                      Public URL:{" "}
                      <code className="rounded bg-muted px-1 py-0.5 text-xs">
                        /blog/{previewSlug}
                      </code>
                    </FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
                    <Textarea
                      id={descriptionId}
                      value={description}
                      onChange={(e) => {
                        setDescription(e.target.value);
                        markUnsaved();
                      }}
                      rows={3}
                      maxLength={1000}
                      disabled={!canSave || isPending}
                      placeholder="A concise summary displayed on the public blog grid..."
                    />
                  </Field>
                </FieldGroup>

                <Field>
                  <FieldLabel>Thumbnail</FieldLabel>
                  <ThumbnailUploader
                    value={thumbnail}
                    onChange={(url) => {
                      setThumbnail(url);
                      markUnsaved();
                    }}
                    disabled={!canSave || isPending}
                  />
                </Field>
              </div>
            </CardContent>
          </Card>

          <MemoizedPlateEditor
            initialValue={initialEditorValue}
            readOnly={!canSave}
            onChange={handleEditorChange}
          />
        </div>
      </Activity>
    </div>
  );
}
