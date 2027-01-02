import type { AppLocale } from "@/constants";
import type { formats } from "@/lib/i18n";
import type adminCheckinMessages from "@/translations/admin/checkin/en.json";
import type adminJudgingMessages from "@/translations/admin/judging/en.json";
import type authMessages from "@/translations/auth/en.json";
import type blogMessages from "@/translations/blog/en.json";
import type commonMessages from "@/translations/common/en.json";
import type magicLinkEmailMessages from "@/translations/email/magic-link/en.json";
import type judgingMessages from "@/translations/judging/en.json";
import type manifestMessages from "@/translations/manifest/en.json";
import type homePageMessages from "@/translations/pages/home/en.json";
import type registerMessages from "@/translations/register/en.json";
import type reservationsMessages from "@/translations/reservations/en.json";
import type uploadsMessages from "@/translations/uploads/en.json";
import type { Env } from "./env";

type AppMessages = {
  common: typeof commonMessages;
  auth: typeof authMessages;
  blog: typeof blogMessages;
  judging: typeof judgingMessages;
  manifest: typeof manifestMessages;
  register: typeof registerMessages;
  reservations: typeof reservationsMessages;
  uploads: typeof uploadsMessages;
  admin: typeof adminCheckinMessages.admin & typeof adminJudgingMessages.admin;
  email: typeof magicLinkEmailMessages.email;
  pages: typeof homePageMessages.pages;
};

declare module "next-intl" {
  interface AppConfig {
    Locale: AppLocale;
    Messages: AppMessages;
    Formats: typeof formats;
  }
}

declare global {
  type IntlMessages = AppMessages;
  namespace NodeJS {
    interface ProcessEnv extends Env {}
  }
}
