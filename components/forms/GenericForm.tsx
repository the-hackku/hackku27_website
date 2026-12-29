import { zodResolver } from "@hookform/resolvers/zod";
import { Lock } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import {
  type DefaultValues,
  type FieldValues,
  FormProvider,
  useForm,
} from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { FormCheckboxField } from "@/components/customui/form-inputs/FormCheckboxField";
import { ComboboxSelect } from "@/components/customui/form-inputs/FormCombobox";
import { FormInputField } from "@/components/customui/form-inputs/FormInputField";
import { FormSelectField } from "@/components/customui/form-inputs/FormSelectField";

const FormPdfField = dynamic(
  () =>
    import("@/components/customui/form-inputs/FormPdfField").then(
      (mod) => mod.FormPdfField,
    ),
  { ssr: false },
);

import { useTurnstile } from "@/components/hooks/useTurnstile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { readClientCookie, writeClientCookie } from "@/lib/clientCookies";
import type { FieldConfig, FormConfig } from "@/types/form";
import type { TurnstileAction } from "@/types/turnstile";
import { FormCountryComboboxField } from "../customui/form-inputs/FormCountryField";
import { FormPhoneField } from "../customui/form-inputs/FormPhoneField";

interface GenericFormProps<TValues extends FieldValues> {
  schema: z.ZodType<TValues, z.ZodType>;
  config: FormConfig<TValues>;
  onSubmit(values: TValues, turnstileToken?: string): unknown;
  defaultValues?: DefaultValues<TValues>;
  lockedFields?: Partial<TValues>;
  draftCookieKey?: string;
  submitLabel?: string;
  turnstileAction?: TurnstileAction;
}

export function GenericForm<TValues extends FieldValues>({
  schema,
  config,
  onSubmit,
  defaultValues,
  lockedFields,
  draftCookieKey,
  submitLabel = "Submit",
  turnstileAction,
}: GenericFormProps<TValues>) {
  const [progress, setProgress] = useState(0);
  const turnstile = useTurnstile(turnstileAction);

  const lockedKeySet = useMemo(() => {
    if (!lockedFields) {
      return new Set<string>();
    }
    return new Set(
      Object.entries(lockedFields)
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key),
    );
  }, [lockedFields]);

  const mergedInitialDefaults = useMemo(
    () =>
      ({
        ...(defaultValues ?? {}),
        ...(lockedFields ?? {}),
      }) as DefaultValues<TValues>,
    [defaultValues, lockedFields],
  );

  const form = useForm<TValues>({
    resolver: zodResolver(schema as never) as never,
    mode: "onChange",
    defaultValues: mergedInitialDefaults,
  });

  const {
    watch,
    handleSubmit,
    reset,
    formState: { isSubmitting, isValid },
  } = form;
  const currentValues = watch();

  useEffect(() => {
    if (!draftCookieKey) {
      return;
    }

    const saved = readClientCookie(draftCookieKey);
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as Record<string, unknown>;
        let removedLockedKey = false;
        const sanitizedParsed: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(parsed)) {
          if (lockedKeySet.has(key)) {
            removedLockedKey = true;
            continue;
          }
          sanitizedParsed[key] = value;
        }

        if (removedLockedKey) {
          writeClientCookie(draftCookieKey, JSON.stringify(sanitizedParsed));
        }

        const fallbacks = defaultValues ?? ({} as DefaultValues<TValues>);
        reset({
          ...fallbacks,
          ...(sanitizedParsed as Partial<TValues>),
          ...(lockedFields ?? {}),
        } as DefaultValues<TValues>);
      } catch (error) {
        console.error("Failed to parse saved form data:", error);
      }
    } else if (lockedKeySet.size > 0) {
      reset(mergedInitialDefaults);
    }
  }, [
    draftCookieKey,
    defaultValues,
    lockedFields,
    lockedKeySet,
    mergedInitialDefaults,
    reset,
  ]);

  useEffect(() => {
    if (!draftCookieKey) {
      return;
    }
    const subscription = watch((values) => {
      const savableValues = Object.fromEntries(
        Object.entries(values).filter(
          ([key]) =>
            config[key as keyof TValues]?.type !== "file" &&
            config[key as keyof TValues]?.type !== "pdf" &&
            !lockedKeySet.has(key),
        ),
      );
      writeClientCookie(draftCookieKey, JSON.stringify(savableValues));
    });
    return () => subscription.unsubscribe();
  }, [watch, draftCookieKey, config, lockedKeySet]);

  useEffect(() => {
    const totalFields = Object.keys(config).filter((key) => {
      const fieldConfig = config[key as keyof TValues];
      return fieldConfig.renderIf
        ? fieldConfig.renderIf(currentValues as Partial<TValues>)
        : true;
    }).length;

    const filledFields = Object.keys(config).reduce((acc, key) => {
      const val = currentValues[key as keyof TValues];
      const isVisible =
        config[key as keyof TValues].renderIf?.(
          currentValues as Partial<TValues>,
        ) ?? true;
      if (!isVisible) {
        return acc;
      }

      const hasValue =
        typeof val === "boolean"
          ? val
          : Array.isArray(val)
            ? val.length > 0
            : Boolean(val);
      return acc + (hasValue ? 1 : 0);
    }, 0);

    const calculatedProgress =
      totalFields === 0 ? 0 : Math.round((filledFields / totalFields) * 100);
    setProgress(isValid ? 100 : Math.min(calculatedProgress, 99));
  }, [currentValues, config, isValid]);

  const groupedFields = Object.entries(config).reduce(
    (acc, [key, fieldConfig]) => {
      const configItem = fieldConfig as FieldConfig<TValues>;
      const group = configItem.group || "General";
      if (!acc[group]) {
        acc[group] = [];
      }
      acc[group].push({ key, ...configItem });
      return acc;
    },
    {} as Record<string, (FieldConfig<TValues> & { key: string })[]>,
  );

  const renderField = (key: string, fieldConfig: FieldConfig<TValues>) => {
    if (
      fieldConfig.renderIf &&
      !fieldConfig.renderIf(currentValues as Partial<TValues>)
    ) {
      return null;
    }

    const isRequired =
      typeof fieldConfig.required === "function"
        ? fieldConfig.required(currentValues as Partial<TValues>)
        : fieldConfig.required;

    const isLocked = lockedKeySet.has(key);

    const commonProps = {
      name: key,
      label: isLocked ? (
        <span className="inline-flex items-center gap-1.5">
          <span>{fieldConfig.label}</span>
          <Badge variant="secondary" className="gap-1 text-xs font-normal">
            <Lock className="size-3" />
            Locked by group
          </Badge>
        </span>
      ) : (
        fieldConfig.label
      ),
      placeholder: fieldConfig.placeholder,
      required: isRequired,
      disabled: isLocked,
    };

    // Removed the `key` prop from the individual components here,
    // as it is now being handled by the wrapper <div> in the render loop below.
    switch (fieldConfig.type) {
      case "text":
      case "number":
      case "email":
      case "file":
        return <FormInputField {...commonProps} type={fieldConfig.type} />;
      case "tel":
        return <FormPhoneField {...commonProps} />;
      case "select":
        return (
          <FormSelectField
            {...commonProps}
            options={(fieldConfig.options || []).map((opt) => ({
              ...opt,
              value: String(opt.value),
            }))}
          />
        );
      case "combobox":
        return (
          <ComboboxSelect
            {...commonProps}
            options={(fieldConfig.options || []).map((opt) => ({
              ...opt,
              value: String(opt.value),
            }))}
            multiselect={fieldConfig.multiselect}
          />
        );
      case "country":
        return <FormCountryComboboxField {...commonProps} />;
      case "checkbox":
        return <FormCheckboxField {...commonProps} />;
      case "pdf":
        return (
          <FormPdfField
            {...commonProps}
            preferredMaxPages={fieldConfig.preferredMaxPages}
          />
        );
      default:
        return null;
    }
  };

  const handleFormSubmit = async (values: TValues) => {
    const mergedValues =
      lockedKeySet.size > 0
        ? ({ ...values, ...(lockedFields ?? {}) } as TValues)
        : values;

    if (!turnstileAction) {
      await onSubmit(mergedValues);
      return;
    }

    let turnstileToken: string;
    try {
      turnstileToken = await turnstile.execute();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Bot verification failed. Please try again.",
      );
      return;
    }

    try {
      await onSubmit(mergedValues, turnstileToken);
    } finally {
      turnstile.reset();
    }
  };

  return (
    <FormProvider {...form}>
      <form onSubmit={handleSubmit(handleFormSubmit)} className="space-y-8">
        {Object.entries(groupedFields).map(([groupName, fields]) => {
          const hasVisibleFields = fields.some(
            (field) =>
              !field.renderIf ||
              field.renderIf(currentValues as Partial<TValues>),
          );

          if (!hasVisibleFields) {
            return null;
          }

          return (
            <div key={groupName} className="space-y-4">
              {groupName !== "General" && (
                <h2 className="text-lg font-semibold border-b pb-2">
                  {groupName}
                </h2>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {fields.map((field) => {
                  const fieldComponent = renderField(field.key, field);
                  if (!fieldComponent) {
                    return null;
                  }

                  const isFullWidth =
                    "fullWidth" in field && Boolean(field.fullWidth);

                  return (
                    <div
                      key={field.key}
                      className={isFullWidth ? "md:col-span-2" : ""}>
                      {fieldComponent}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}

        <div className="pt-4 border-t">
          {turnstileAction ? (
            <div
              ref={turnstile.containerRef}
              className="sr-only"
              aria-hidden="true"
            />
          ) : null}
          <div className="flex justify-between items-center mb-2">
            <Progress value={progress} className="flex-1 mr-4" />
            <span className="text-sm font-medium">{progress}%</span>
          </div>
          <Button
            type="submit"
            disabled={isSubmitting}
            className="w-full bg-blue-500 text-white hover:bg-blue-600 transition">
            {/** biome-ignore lint/suspicious/noLeakedRender: submitLabel is meant to be displayed */}
            {isSubmitting ? "Submitting..." : submitLabel}
          </Button>
        </div>
      </form>
    </FormProvider>
  );
}
