"use server";

import { cookies } from "next/headers";
import { type AppLocale, i18n } from "@/constants";
import { isSupportedLocale } from "@/lib/i18n";

export async function setLocale(
  locale: string,
): Promise<{ success: true; locale: AppLocale } | { success: false }> {
  if (!isSupportedLocale(locale)) {
    return { success: false };
  }

  const cookieStore = await cookies();
  cookieStore.set(i18n.cookieName, locale, {
    path: "/",
    sameSite: "lax",
    httpOnly: false,
    maxAge: i18n.cookieMaxAgeSeconds,
  });

  return { success: true, locale };
}
