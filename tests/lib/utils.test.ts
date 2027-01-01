import { afterEach, describe, expect, test } from "bun:test";
import {
  buildBlogIndexJsonLd,
  buildBlogPostingJsonLd,
  buildBreadcrumbJsonLd,
  buildSiteJsonLd,
  cn,
  formatDecimal,
  formatPercent,
  getSiteBaseUrl,
  slugifyTitle,
  toAbsoluteUrl,
} from "@/lib/utils";

describe("lib/utils", () => {
  describe("cn", () => {
    test("merges class names and resolves Tailwind conflicts", () => {
      expect(cn("px-2", "py-1", "px-4")).toBe("py-1 px-4");
    });

    test("handles conditional and falsy class values", () => {
      expect(cn("base", false && "hidden", undefined, null, "active")).toBe(
        "base active",
      );
      expect(cn()).toBe("");
    });
  });

  describe("formatDecimal", () => {
    test("formats finite numbers with default and custom precision", () => {
      expect(formatDecimal(3.14159)).toBe("3.14");
      expect(formatDecimal(3.14159, 3)).toBe("3.142");
      expect(formatDecimal(0, 0)).toBe("0");
      expect(formatDecimal(-1.5, 2)).toBe("-1.50");
    });

    test("returns em dash for non-finite values", () => {
      expect(formatDecimal(Number.NaN)).toBe("—");
      expect(formatDecimal(Number.POSITIVE_INFINITY)).toBe("—");
      expect(formatDecimal(Number.NEGATIVE_INFINITY)).toBe("—");
    });
  });

  describe("formatPercent", () => {
    test("formats ratios as percentages with one decimal place", () => {
      expect(formatPercent(0)).toBe("0.0%");
      expect(formatPercent(0.755)).toBe("75.5%");
      expect(formatPercent(1)).toBe("100.0%");
    });

    test("returns em dash for non-finite values", () => {
      expect(formatPercent(Number.NaN)).toBe("—");
      expect(formatPercent(Number.POSITIVE_INFINITY)).toBe("—");
      expect(formatPercent(Number.NEGATIVE_INFINITY)).toBe("—");
    });
  });

  describe("slugifyTitle", () => {
    test("converts titles into lowercase underscore-separated slugs", () => {
      expect(slugifyTitle("HackKU 2027 Registration Is Open!")).toBe(
        "hackku_2027_registration_is_open",
      );
      expect(slugifyTitle("  Hello---World__Test  ")).toBe("hello_world_test");
    });

    test("falls back to untitled_post for empty or punctuation-only titles", () => {
      expect(slugifyTitle("")).toBe("untitled_post");
      expect(slugifyTitle("   !!!   ")).toBe("untitled_post");
    });

    test("truncates slugs to 120 characters", () => {
      const longTitle = "a".repeat(200);
      expect(slugifyTitle(longTitle)).toHaveLength(60);
    });
  });

  describe("blog URL & JSON-LD helpers", () => {
    const originalAuthUrl = process.env.BETTER_AUTH_URL;

    afterEach(() => {
      if (originalAuthUrl === undefined) {
        Reflect.deleteProperty(process.env, "BETTER_AUTH_URL");
      } else {
        process.env.BETTER_AUTH_URL = originalAuthUrl;
      }
    });

    test("getSiteBaseUrl strips trailing slashes and falls back to localhost", () => {
      process.env.BETTER_AUTH_URL = "https://hackku.org///";
      expect(getSiteBaseUrl()).toBe("https://hackku.org");

      Reflect.deleteProperty(process.env, "BETTER_AUTH_URL");
      expect(getSiteBaseUrl()).toBe("http://localhost:3000");
    });

    test("toAbsoluteUrl resolves relative paths and preserves absolute URLs", () => {
      process.env.BETTER_AUTH_URL = "https://hackku.org";
      expect(toAbsoluteUrl("/blog/welcome")).toBe(
        "https://hackku.org/blog/welcome",
      );
      expect(toAbsoluteUrl("https://cdn.example.com/img.png")).toBe(
        "https://cdn.example.com/img.png",
      );
    });

    test("buildSiteJsonLd returns Organization and WebSite graph with absolute URLs", () => {
      process.env.BETTER_AUTH_URL = "https://hackku.org";
      const doc = buildSiteJsonLd() as {
        "@context": string;
        "@graph": Record<string, unknown>[];
      };

      expect(doc["@context"]).toBe("https://schema.org");
      expect(doc["@graph"]).toHaveLength(2);
      expect(doc["@graph"][0]?.["@type"]).toBe("Organization");
      expect(doc["@graph"][0]?.["@id"]).toBe(
        "https://hackku.org/#organization",
      );
      expect(doc["@graph"][1]?.["@type"]).toBe("WebSite");
      expect(doc["@graph"][1]?.publisher).toEqual({
        "@id": "https://hackku.org/#organization",
      });
    });

    test("buildBlogIndexJsonLd builds Blog schema and omits empty description", () => {
      process.env.BETTER_AUTH_URL = "https://hackku.org";

      const withDesc = buildBlogIndexJsonLd({
        name: "  HackKU Blog  ",
        description: "  Latest updates  ",
      }) as Record<string, unknown>;
      expect(withDesc["@type"]).toBe("Blog");
      expect(withDesc.url).toBe("https://hackku.org/blog");
      expect(withDesc.name).toBe("HackKU Blog");
      expect(withDesc.description).toBe("Latest updates");

      const withoutDesc = buildBlogIndexJsonLd({
        name: "HackKU Blog",
        description: "   ",
      }) as Record<string, unknown>;
      expect("description" in withoutDesc).toBe(false);
    });

    test("buildBlogPostingJsonLd populates fields and omits empty optionals", () => {
      process.env.BETTER_AUTH_URL = "https://hackku.org";
      const published = new Date("2027-01-01T12:00:00.000Z");
      const modified = "2027-01-02T15:30:00.000Z";

      const full = buildBlogPostingJsonLd({
        slug: "launch_post",
        title: "  Launch Post  ",
        description: "  Summary  ",
        image: "/images/cover.png",
        datePublished: published,
        dateModified: modified,
        authorName: "  Ada Lovelace  ",
        keywords: ["  hackathon ", "", "  ku  "],
      }) as Record<string, unknown>;

      expect(full["@type"]).toBe("BlogPosting");
      expect(full.headline).toBe("Launch Post");
      expect(full.description).toBe("Summary");
      expect(full.image).toBe("https://hackku.org/images/cover.png");
      expect(full.datePublished).toBe("2027-01-01T12:00:00.000Z");
      expect(full.dateModified).toBe("2027-01-02T15:30:00.000Z");
      expect(full.author).toEqual({
        "@type": "Person",
        name: "Ada Lovelace",
      });
      expect(full.keywords).toEqual(["hackathon", "ku"]);
      expect(full.mainEntityOfPage).toEqual({
        "@type": "WebPage",
        "@id": "https://hackku.org/blog/launch_post",
      });

      const minimal = buildBlogPostingJsonLd({
        slug: "minimal_post",
        title: "Minimal",
        description: null,
        image: null,
        datePublished: published,
        dateModified: published,
        authorName: null,
        keywords: ["   "],
      }) as Record<string, unknown>;

      expect("description" in minimal).toBe(false);
      expect("image" in minimal).toBe(false);
      expect("keywords" in minimal).toBe(false);
      expect(minimal.author).toEqual({
        "@type": "Organization",
        name: "HackKU",
        url: "https://hackku.org",
      });
    });

    test("buildBreadcrumbJsonLd creates 1-indexed ListItems with absolute URLs", () => {
      process.env.BETTER_AUTH_URL = "https://hackku.org";
      const breadcrumbs = buildBreadcrumbJsonLd([
        { name: "Home", path: "/" },
        { name: "Blog", path: "/blog" },
        { name: "  My Post  ", path: "/blog/my_post" },
      ]) as {
        "@type": string;
        itemListElement: {
          "@type": string;
          position: number;
          name: string;
          item: string;
        }[];
      };

      expect(breadcrumbs["@type"]).toBe("BreadcrumbList");
      expect(breadcrumbs.itemListElement).toEqual([
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: "https://hackku.org/",
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Blog",
          item: "https://hackku.org/blog",
        },
        {
          "@type": "ListItem",
          position: 3,
          name: "My Post",
          item: "https://hackku.org/blog/my_post",
        },
      ]);
    });
  });
});
