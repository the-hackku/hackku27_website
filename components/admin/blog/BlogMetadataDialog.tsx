"use client";

import { useRouter } from "next/navigation";
import { useActionState, useId, useState } from "react";
import { toast } from "sonner";
import { updateBlogMetadata } from "@/app/actions/blog";
import { ThumbnailUploader } from "@/components/admin/blog/ThumbnailUploader";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { BlogMetadataTarget } from "@/types/schemas/blog";

interface BlogMetadataDialogProps {
  blog: BlogMetadataTarget | null;
  open: boolean;
  onOpenChange(open: boolean): void;
}

function BlogMetadataForm({
  blog,
  onClose,
}: {
  blog: BlogMetadataTarget;
  onClose(): void;
}) {
  const router = useRouter();
  const titleId = useId();
  const descriptionId = useId();
  const [thumbnail, setThumbnail] = useState<string | null>(blog.thumbnail);

  const [state, formAction, isPending] = useActionState(
    async (_prev: { error: string | null }, formData: FormData) => {
      const title = String(formData.get("title") ?? "").trim();
      const description = String(formData.get("description") ?? "").trim();

      const result = await updateBlogMetadata({
        id: blog.id,
        title,
        description,
        thumbnail,
      });

      if (!result.success) {
        toast.error(result.error);
        return { error: result.error };
      }

      toast.success("Blog metadata updated.");
      router.refresh();
      onClose();
      return { error: null };
    },
    { error: null },
  );

  return (
    <form action={formAction} className="flex flex-col gap-6">
      <FieldGroup>
        <Field data-invalid={Boolean(state.error) || undefined}>
          <FieldLabel htmlFor={titleId}>Title</FieldLabel>
          <Input
            id={titleId}
            name="title"
            defaultValue={blog.title}
            required
            maxLength={200}
            disabled={isPending}
            aria-invalid={Boolean(state.error) || undefined}
            placeholder="Enter post title..."
          />
          <FieldDescription>
            Changing the title also updates the post URL slug.
          </FieldDescription>
          {state.error ? <FieldError>{state.error}</FieldError> : null}
        </Field>

        <Field>
          <FieldLabel htmlFor={descriptionId}>Description</FieldLabel>
          <Textarea
            id={descriptionId}
            name="description"
            defaultValue={blog.description}
            rows={3}
            maxLength={1000}
            disabled={isPending}
            placeholder="Write a short summary shown on the blog index..."
          />
        </Field>

        <Field>
          <FieldLabel>Thumbnail</FieldLabel>
          <ThumbnailUploader
            value={thumbnail}
            onChange={setThumbnail}
            disabled={isPending}
          />
        </Field>
      </FieldGroup>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={isPending}
          onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={isPending}>
          {isPending ? <Spinner data-icon="inline-start" /> : null}
          Save changes
        </Button>
      </DialogFooter>
    </form>
  );
}

export function BlogMetadataDialog({
  blog,
  open,
  onOpenChange,
}: BlogMetadataDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit Blog Details</DialogTitle>
          <DialogDescription>
            Update the title, summary description, or thumbnail image for this
            post.
          </DialogDescription>
        </DialogHeader>
        {blog ? (
          <BlogMetadataForm
            key={blog.id}
            blog={blog}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
