import { cookies } from "next/headers";
import {
  createFormatter,
  createTranslator,
  type Formats,
  hasLocale,
  type NamespaceKeys,
  type NestedKeyOf,
} from "next-intl";
import { getRequestConfig } from "next-intl/server";
import { type AppLocale, i18n } from "@/constants";

export const formats = {
  dateTime: {
    short: {
      day: "numeric",
      month: "short",
      year: "numeric",
    },
    long: {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    },
    dateTimeShort: {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    },
    timeOnly: {
      hour: "numeric",
      minute: "2-digit",
    },
  },
  number: {
    integer: {
      maximumFractionDigits: 0,
    },
    decimal: {
      maximumFractionDigits: 2,
    },
    currency: {
      style: "currency",
      currency: "USD",
    },
    percent: {
      style: "percent",
      maximumFractionDigits: 1,
    },
  },
  list: {
    enumeration: {
      style: "long",
      type: "conjunction",
    },
    disjunction: {
      style: "long",
      type: "disjunction",
    },
  },
} satisfies Formats;

export function isSupportedLocale(
  value: string | undefined | null,
): value is AppLocale {
  return hasLocale(i18n.supportedLocales, value);
}

export async function loadMessages(locale: AppLocale) {
  const [
    common,
    auth,
    blog,
    judging,
    manifest,
    register,
    reservations,
    uploads,
    adminCheckin,
    adminJudging,
    magicLinkEmail,
    homePage,
  ] = await Promise.all([
    import(`@/translations/common/${locale}.json`),
    import(`@/translations/auth/${locale}.json`),
    import(`@/translations/blog/${locale}.json`),
    import(`@/translations/judging/${locale}.json`),
    import(`@/translations/manifest/${locale}.json`),
    import(`@/translations/register/${locale}.json`),
    import(`@/translations/reservations/${locale}.json`),
    import(`@/translations/uploads/${locale}.json`),
    import(`@/translations/admin/checkin/${locale}.json`),
    import(`@/translations/admin/judging/${locale}.json`),
    import(`@/translations/email/magic-link/${locale}.json`),
    import(`@/translations/pages/home/${locale}.json`),
  ]);

  return {
    common: common.default,
    auth: auth.default,
    blog: blog.default,
    judging: judging.default,
    manifest: manifest.default,
    register: register.default,
    reservations: reservations.default,
    uploads: uploads.default,
    admin: {
      ...adminCheckin.default.admin,
      ...adminJudging.default.admin,
    },
    email: {
      ...magicLinkEmail.default.email,
    },
    pages: {
      ...homePage.default.pages,
    },
  };
}

export async function resolveRequestLocale(
  explicitLocale?: string | null,
): Promise<AppLocale> {
  if (isSupportedLocale(explicitLocale)) {
    return explicitLocale;
  }

  try {
    const cookieStore = await cookies();
    const cookieLocale = cookieStore.get(i18n.cookieName)?.value;
    if (isSupportedLocale(cookieLocale)) {
      return cookieLocale;
    }
  } catch {
    // Outside a Next.js request lifecycle (e.g., scripts, tests, background jobs)
  }

  return i18n.defaultLocale;
}

export async function getStandaloneTranslator<
  NestedKey extends NamespaceKeys<
    IntlMessages,
    NestedKeyOf<IntlMessages>
  > = never,
>(namespace?: NestedKey, explicitLocale?: string | null) {
  const locale = await resolveRequestLocale(explicitLocale);
  const messages = await loadMessages(locale);
  return createTranslator({
    locale,
    messages,
    formats,
    timeZone: i18n.defaultTimeZone,
    namespace,
  });
}

export async function getStandaloneFormatter(explicitLocale?: string | null) {
  const locale = await resolveRequestLocale(explicitLocale);
  return createFormatter({
    locale,
    formats,
    timeZone: i18n.defaultTimeZone,
  });
}

export default getRequestConfig(async ({ locale: explicitLocale }) => {
  const locale = await resolveRequestLocale(explicitLocale);

  return {
    locale,
    messages: await loadMessages(locale),
    formats,
    timeZone: i18n.defaultTimeZone,
  };
});
