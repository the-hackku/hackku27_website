"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { registerUser } from "@/app/actions/register";
import { GenericForm } from "@/components/forms/GenericForm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { event } from "@/constants";
import type { FormConfig } from "@/types/form";
import {
  type VisitorRegistrationData,
  visitorRegistrationSchema,
} from "@/types/schemas/participantForm";

const VISITOR_FORM_CONFIG: FormConfig<VisitorRegistrationData> = {
  firstName: {
    type: "text",
    label: "First Name",
    placeholder: "First name",
    required: true,
    group: "Visitor Information",
  },
  lastName: {
    type: "text",
    label: "Last Name",
    placeholder: "Last name",
    required: true,
    group: "Visitor Information",
  },
  agreeHackKUCode: {
    type: "checkbox",
    label: (
      <span>
        I have read and agree to the{" "}
        <Link
          href="/legal/code-of-conduct"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800">
          HackKU Code of Conduct
        </Link>
        .
      </span>
    ),
    required: true,
    fullWidth: true,
    group: "Agreements & Waivers",
  },
  agreeMLHCode: {
    type: "checkbox",
    label: (
      <span>
        I have read and agree to the{" "}
        <Link
          href="https://static.mlh.io/docs/mlh-code-of-conduct.pdf"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800">
          MLH Code of Conduct
        </Link>
        .
      </span>
    ),
    required: true,
    fullWidth: true,
    group: "Agreements & Waivers",
  },
  photoWaiver: {
    type: "checkbox",
    label: (
      <span>
        I agree to the{" "}
        <Link
          href="/legal/waiver"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800">
          HackKU Photo & Media Waiver
        </Link>
        .
      </span>
    ),
    required: true,
    fullWidth: true,
    group: "Agreements & Waivers",
  },
};

export function VisitorForm({
  prefillData,
  groupName,
}: {
  prefillData?: Partial<VisitorRegistrationData> | null;
  groupName: string;
}) {
  const router = useRouter();

  const onSubmit = async (data: VisitorRegistrationData) => {
    try {
      const result = await registerUser(data, undefined, "visitor");
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success("Visitor registration complete!");
      router.push("/profile");
      router.refresh();
    } catch (error) {
      console.error("Visitor registration failed:", error);
      toast.error(
        "An unexpected error occurred during registration. Please try again.",
      );
    }
  };

  return (
    <Card className="w-full max-w-2xl mx-auto border-none shadow-none">
      <CardHeader className="flex flex-col gap-3">
        <CardTitle className="text-2xl font-bold text-center">
          HackKU Visitor Registration
        </CardTitle>
        <Alert>
          <AlertTitle>Visiting Group: {groupName}</AlertTitle>
          <AlertDescription>
            Complete this shortened registration form to confirm your visit with{" "}
            {groupName}. All fields and agreements below are required.
          </AlertDescription>
        </Alert>
      </CardHeader>
      <CardContent>
        <GenericForm
          schema={visitorRegistrationSchema as never}
          config={VISITOR_FORM_CONFIG}
          onSubmit={onSubmit}
          defaultValues={{
            firstName: prefillData?.firstName ?? "",
            lastName: prefillData?.lastName ?? "",
            agreeHackKUCode: false,
            agreeMLHCode: false,
            photoWaiver: false,
          }}
          submitLabel="Complete Visitor Registration"
        />
        <p className="text-xs text-center mt-8 text-muted-foreground">
          Have questions? Email us at{" "}
          <Link href={`mailto:${event.supportEmail}`} className="underline">
            {event.supportEmail}
          </Link>
          .
        </p>
      </CardContent>
    </Card>
  );
}
