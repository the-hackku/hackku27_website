"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { registerUser } from "@/app/actions/register";
import { GenericForm } from "@/components/forms/GenericForm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { event } from "@/constants";
import { authClient } from "@/lib/auth/auth-client";
import { clearClientCookie } from "@/lib/clientCookies";
import type { FormConfig } from "@/types/form";
import {
  type VisitorRegistrationData,
  visitorRegistrationSchema,
} from "@/types/schemas/participantForm";
import { TURNSTILE_ACTIONS } from "@/types/turnstile";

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

const VISITOR_DRAFT_COOKIE_PREFIX = "hackku_visitor_form_";

export function VisitorForm({
  userId,
  prefillData,
  groupName,
}: {
  userId: string;
  prefillData?: Partial<VisitorRegistrationData> | null;
  groupName: string;
}) {
  const router = useRouter();
  const draftCookieKey = `${VISITOR_DRAFT_COOKIE_PREFIX}${userId}`;

  const onSubmit = async (
    data: VisitorRegistrationData,
    turnstileToken?: string,
  ) => {
    try {
      const result = await registerUser(
        data,
        undefined,
        "visitor",
        turnstileToken,
      );
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      clearClientCookie(draftCookieKey);
      // Invalidate Better Auth's JWE cookie cache so useSession() immediately reflects isRegistered: true and role: "visitor".
      await authClient.getSession({
        query: { disableCookieCache: true },
      });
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
    <Card className="max-w-3xl mx-auto mt-2 border-none shadow-none ring-0">
      <CardHeader className="bg-white">
        <CardTitle className="text-center text-xl py-4">
          {event.hackathonName} Visitor Registration
        </CardTitle>
        <p className="pt-4 text-sm">
          {event.hackathonName} will be held at {event.location} from{" "}
          {event.dates}, in-person. For more information, reach out to{" "}
          <Link href={`mailto:${event.supportEmail}`} className="underline">
            {event.supportEmail}
          </Link>
          .
        </p>
        <p className="pt-2 text-sm">
          <b>ALL</b> high schoolers under the age of 18 must have an adult
          chaperone in attendance with them.
        </p>
        <p className="py-2 text-sm">
          We are excited to welcome you in April! ❤️😁
        </p>
        <Alert className="my-2">
          <AlertTitle>Group Registration: {groupName}</AlertTitle>
          <AlertDescription>
            You are registering as a visitor as part of {groupName}. Complete
            the shortened form and agreements below to confirm your visit.
          </AlertDescription>
        </Alert>
        <hr />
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
          draftCookieKey={draftCookieKey}
          submitLabel="Complete Visitor Registration"
          turnstileAction={TURNSTILE_ACTIONS.registerVisitor}
        />
        <p className="text-xs text-center mt-8 text-gray-500">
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
