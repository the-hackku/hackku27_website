import { CalendarIcon, ImageIcon, UserIcon } from "lucide-react";
import Link from "next/link";
import { BlogThumbnail } from "@/components/blog/BlogThumbnail";
import { AspectRatio } from "@/components/ui/aspect-ratio";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { PublicBlogCardItem } from "@/types/schemas/blog";

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function BlogCard({ blog }: { blog: PublicBlogCardItem }) {
  return (
    <Link
      href={`/blog/${blog.slug}`}
      className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Card className="flex h-full flex-col pt-0 transition-shadow duration-200 group-hover:shadow-md">
        <AspectRatio ratio={16 / 9} className="overflow-hidden bg-muted">
          {blog.thumbnail ? (
            <BlogThumbnail
              src={blog.thumbnail}
              alt={blog.title}
              sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
              className="transition-transform duration-300 group-hover:scale-[1.02]"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-muted-foreground/50">
              <ImageIcon className="size-10" />
            </div>
          )}
        </AspectRatio>

        <CardHeader className="flex-1">
          <CardTitle className="line-clamp-2 text-lg leading-snug group-hover:underline">
            {blog.title}
          </CardTitle>
          {blog.description ? (
            <CardDescription className="line-clamp-3">
              {blog.description}
            </CardDescription>
          ) : null}
        </CardHeader>

        <CardFooter className="flex items-center justify-between gap-2 border-t pt-3 text-muted-foreground text-xs">
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <UserIcon className="size-3.5 shrink-0" />
            <span className="truncate">{blog.author?.name ?? "HackKU"}</span>
          </span>
          <time
            dateTime={blog.createdAt.toISOString()}
            className="flex shrink-0 items-center gap-1.5 tabular-nums">
            <CalendarIcon className="size-3.5 shrink-0" />
            {dateFormatter.format(blog.createdAt)}
          </time>
        </CardFooter>
      </Card>
    </Link>
  );
}
