import type { MetadataRoute } from "next";
import { getTranslations } from "next-intl/server";
import { i18n } from "@/constants";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const t = await getTranslations({
    locale: i18n.defaultLocale,
    namespace: "manifest",
  });

  return {
    name: t("name"),
    short_name: t("shortName"),
    description: t("description"),
    start_url: "/profile",
    display: "standalone",
    background_color: "#fff",
    theme_color: "#fff",
    icons: [
      {
        src: "/favicon.ico",
        sizes: "any",
        type: "image/x-icon",
      },
    ],
  };
}
