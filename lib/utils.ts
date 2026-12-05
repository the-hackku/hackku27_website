import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

const NON_ALPHANUMERIC_REGEX = /[^a-z0-9]+/g;
const LEADING_TRAILING_UNDERSCORE_REGEX = /^_+|_+$/g;

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDecimal(value: number, digits = 2): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(digits);
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .trim()
    .replace(NON_ALPHANUMERIC_REGEX, "_")
    .replace(LEADING_TRAILING_UNDERSCORE_REGEX, "");

  return slug.length > 0 ? slug.slice(0, 120) : "untitled_post";
}
