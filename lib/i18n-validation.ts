import { getTranslations } from "next-intl/server";
import type { z } from "zod";

export async function getValidationErrorMap(): Promise<z.core.$ZodErrorMap> {
  const t = await getTranslations("common.validation");

  return (issue) => {
    switch (issue.code) {
      case "too_small": {
        const minimum = Number(issue.minimum);
        if (issue.origin === "string") {
          return t("tooSmallString", { minimum });
        }
        if (issue.origin === "array") {
          return t("tooSmallArray", { minimum });
        }
        return t("tooSmallNumber", { minimum });
      }
      case "too_big": {
        const maximum = Number(issue.maximum);
        if (issue.origin === "string") {
          return t("tooBigString", { maximum });
        }
        if (issue.origin === "array") {
          return t("tooBigArray", { maximum });
        }
        return t("tooBigNumber", { maximum });
      }
      case "invalid_format":
        return t("invalidFormat");
      case "invalid_type":
        return t("invalidType");
      default:
        return;
    }
  };
}
