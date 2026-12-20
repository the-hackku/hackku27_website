"use client";

import { useFormContext } from "react-hook-form";
import { PdfUploadField } from "@/components/customui/PdfUploadField";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

interface FormPdfFieldProps {
  name: string;
  label: string | React.ReactNode;
  required?: boolean;
  disabled?: boolean;
  preferredMaxPages?: number;
}

export function FormPdfField({
  name,
  label,
  required = false,
  disabled = false,
  preferredMaxPages,
}: FormPdfFieldProps) {
  const { control } = useFormContext();

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem className="flex-1 text-base">
          <FormLabel>
            {label}
            {required ? <span className="text-red-500 ml-0.5">*</span> : null}
          </FormLabel>
          <FormControl>
            <PdfUploadField
              value={field.value instanceof File ? field.value : null}
              onChange={(file) => field.onChange(file)}
              disabled={disabled}
              preferredMaxPages={preferredMaxPages}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
