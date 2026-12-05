import { CalendarIcon, ImageIcon, UserIcon } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import {
  Card,
  CardContent,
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
      <Card className="flex h-full flex-col overflow-hidden transition-shadow duration-200 group-hover:shadow-md">
        <div className="relative aspect-video w-full overflow-hidden bg-muted">
          {blog.thumbnail ? (
            <Image
              src={blog.thumbnail}
              alt={blog.title}
              fill
              sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
              className="object-cover transition-transform duration-300 group-hover:scale-[1.02]"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-muted-foreground/50">
              <ImageIcon className="size-10" />
            </div>
          )}
        </div>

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

        <CardContent className="hidden" />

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
