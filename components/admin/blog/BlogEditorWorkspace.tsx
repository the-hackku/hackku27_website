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
import Link from "next/link";
import { useRouter } from "next/navigation";
import { normalizeStaticValue, type Value } from "platejs";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { saveBlogPost } from "@/app/actions/blog";
import { ThumbnailUploader } from "@/components/admin/blog/ThumbnailUploader";
import { BlogPostView } from "@/components/blog/BlogPostView";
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
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { slugifyTitle } from "@/lib/utils";
import type { InitialBlogEditorData } from "@/types/schemas/blog";

const DEFAULT_BLOG_VALUE: Value = normalizeStaticValue([
  {
    type: "p",
    children: [{ text: "" }],
  },
]);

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
  const router = useRouter();
  const titleId = useId();
  const descriptionId = useId();
  const publishedId = useId();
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
  const contentRef = useRef<Value>(
    initialBlog?.content && initialBlog.content.length > 0
      ? (initialBlog.content as Value)
      : DEFAULT_BLOG_VALUE,
  );
  const lastSavedContentJsonRef = useRef<string>(
    JSON.stringify(contentRef.current),
  );
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isPreview, setIsPreview] = useState(false);
  const [isPending, startTransition] = useTransition();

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

  function handleSave() {
    if (!title.trim()) {
      toast.error("Please enter a title before saving.");
      return;
    }

    startTransition(async () => {
      const result = await saveBlogPost({
        id: blogId,
        title: title.trim(),
        description: description.trim(),
        thumbnail,
        content: contentRef.current as Record<string, unknown>[],
        published,
      });

      if (!result.success) {
        toast.error(result.error);
        return;
      }

      const wasNew = !blogId;
      setBlogId(result.data.id);
      setSlug(result.data.slug);
      setPublished(result.data.published);
      lastSavedContentJsonRef.current = JSON.stringify(contentRef.current);
      setHasUnsavedChanges(false);

      toast.success(wasNew ? "Blog post created." : "Blog post saved.");

      if (wasNew) {
        router.replace(`/admin/blog/editor?id=${result.data.id}`);
      } else {
        router.refresh();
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
            size="sm"
            disabled={!canSave || isPending}
            onClick={handleSave}>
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
            createdAt: initialBlog?.createdAt ?? new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          }}
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Post Details</CardTitle>
              <CardDescription>
                Configure the title, summary, cover thumbnail, and visibility
                for this post.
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
                        setHasUnsavedChanges(true);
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
                        setHasUnsavedChanges(true);
                      }}
                      rows={3}
                      maxLength={1000}
                      disabled={!canSave || isPending}
                      placeholder="A concise summary displayed on the public blog grid..."
                    />
                  </Field>

                  <Field orientation="horizontal">
                    <Switch
                      id={publishedId}
                      checked={published}
                      onCheckedChange={(checked) => {
                        setPublished(checked);
                        setHasUnsavedChanges(true);
                      }}
                      disabled={!canSave || isPending}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor={publishedId}>Published</FieldLabel>
                      <FieldDescription>
                        When enabled, this post is visible on the public blog
                        after saving.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                </FieldGroup>

                <Field>
                  <FieldLabel>Thumbnail</FieldLabel>
                  <ThumbnailUploader
                    value={thumbnail}
                    onChange={(url) => {
                      setThumbnail(url);
                      setHasUnsavedChanges(true);
                    }}
                    disabled={!canSave || isPending}
                  />
                </Field>
              </div>
            </CardContent>
          </Card>

          <PlateEditor
            initialValue={contentRef.current}
            readOnly={!canSave}
            onChange={(value) => {
              contentRef.current = value;
              if (
                !hasUnsavedChanges &&
                JSON.stringify(value) !== lastSavedContentJsonRef.current
              ) {
                setHasUnsavedChanges(true);
              }
            }}
          />
        </>
      )}
    </div>
  );
}
