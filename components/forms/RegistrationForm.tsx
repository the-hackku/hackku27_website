"use client";

import Link from "next/link";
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
  clientParticipantRegistrationSchema,
  type ParticipantRegistrationData,
} from "@/types/schemas/participantForm";
import { TURNSTILE_ACTIONS } from "@/types/turnstile";
import {
  predefinedMajors,
  predefinedMinors,
  predefinedSchools,
  raceOptions,
} from "./predefinedOptions";

const DRAFT_COOKIE_PREFIX = "hackku_registration_form_";

export function RegistrationForm({
  userId,
  prefillData,
  lockedFields,
  groupName,
}: {
  userId: string;
  prefillData: ParticipantRegistrationData | null | undefined;
  lockedFields?: Partial<ParticipantRegistrationData>;
  groupName?: string;
}) {
  const draftCookieKey = `${DRAFT_COOKIE_PREFIX}${userId}`;
  const formConfig: FormConfig<ParticipantRegistrationData> = {
    // --- Personal Information ---
    firstName: {
      type: "text",
      label: "First Name",
      placeholder: "First name",
      required: true,
      group: "Personal Information",
    },
    lastName: {
      type: "text",
      label: "Last Name",
      placeholder: "Last name",
      required: true,
      group: "Personal Information",
    },
    phoneNumber: {
      type: "tel",
      label: "Phone Number",
      placeholder: "Phone number",
      required: true,
      group: "Personal Information",
    },
    age: {
      type: "number",
      label: "Age",
      placeholder: "Age",
      required: true,
      group: "Personal Information",
    },
    countryOfResidence: {
      type: "country",
      label: "Country of Residence",
      placeholder: "Select a country...",
      required: true,
      group: "Personal Information",
    },
    genderIdentity: {
      type: "select",
      label: "Gender Identity",
      options: [
        { label: "Male", value: "Male" },
        { label: "Female", value: "Female" },
        { label: "Non-binary", value: "Non-binary" },
        { label: "Other", value: "Other" },
        { label: "Prefer not to Answer", value: "Prefer not to Answer" },
      ],
      required: false,
      group: "Personal Information",
    },
    race: {
      type: "combobox",
      label: "Race",
      placeholder: "Race",
      options: raceOptions,
      multiselect: true,
      required: true,
      group: "Personal Information",
    },
    hispanicOrLatino: {
      type: "select",
      label: "Hispanic or Latino?",
      options: [
        { label: "Yes", value: "Yes" },
        { label: "No", value: "No" },
        { label: "Prefer not to answer", value: "Prefer not to answer" },
      ],
      required: true,
      group: "Personal Information",
    },

    // --- Education Information ---
    currentSchool: {
      type: "combobox",
      label: "Current School",
      placeholder: "Enter School",
      options: predefinedSchools,
      required: true,
      group: "Education Information",
    },
    otherSchool: {
      type: "text",
      label: "Specify School Name",
      placeholder: "e.g., University of Kansas",
      group: "Education Information",
      required: (v) => v.currentSchool === "Other",
      renderIf: (v) => v.currentSchool === "Other",
    },
    levelOfStudy: {
      type: "select",
      label: "Level of Study",
      options: [
        { label: "Undergraduate", value: "Undergraduate" },
        { label: "Graduate", value: "Graduate" },
        { label: "High School", value: "High School" },
        { label: "Other", value: "Other" },
      ],
      required: true,
      group: "Education Information",
    },
    major: {
      type: "combobox",
      label: "Major(s)",
      placeholder: "Select your major(s)",
      options: predefinedMajors,
      multiselect: true,
      required: false,
      group: "Education Information",
      renderIf: (v) => v.levelOfStudy !== "High School",
    },
    minor: {
      type: "combobox",
      label: "Minor(s) / Certificate(s)",
      placeholder: "Select your minor(s)",
      options: predefinedMinors,
      multiselect: true,
      required: false,
      group: "Education Information",
      renderIf: (v) => v.levelOfStudy !== "High School",
    },
    resumeUrl: {
      type: "pdf",
      label: "Upload Resume (PDF)",
      required: false,
      fullWidth: true,
      group: "Education Information",
      preferredMaxPages: 2,
    },

    // --- Chaperone Information (Conditional) ---
    chaperoneFirstName: {
      type: "text",
      label: "Chaperone First Name",
      placeholder: "Chaperone's first name",
      group: "Chaperone Information",
      renderIf: (v) => v.levelOfStudy === "High School",
      required: (v) => v.levelOfStudy === "High School",
    },
    chaperoneLastName: {
      type: "text",
      label: "Chaperone Last Name",
      placeholder: "Chaperone's last name",
      group: "Chaperone Information",
      renderIf: (v) => v.levelOfStudy === "High School",
      required: (v) => v.levelOfStudy === "High School",
    },
    chaperoneEmail: {
      type: "email",
      label: "Chaperone Email",
      placeholder: "Chaperone's email",
      group: "Chaperone Information",
      renderIf: (v) => v.levelOfStudy === "High School",
      required: (v) => v.levelOfStudy === "High School",
    },
    chaperonePhoneNumber: {
      type: "tel",
      label: "Chaperone Phone #",
      placeholder: "Chaperone's phone number",
      group: "Chaperone Information",
      renderIf: (v) => v.levelOfStudy === "High School",
      required: (v) => v.levelOfStudy === "High School",
    },

    // --- Additional Information ---
    tShirtSize: {
      type: "select",
      label: "T-Shirt Size",
      options: [
        { label: "Small", value: "S" },
        { label: "Medium", value: "M" },
        { label: "Large", value: "L" },
        { label: "XL", value: "XL" },
        { label: "XXL", value: "XXL" },
        { label: "XXXL", value: "XXXL" },
      ],
      required: true,
      group: "Additional Information",
    },
    previousHackathons: {
      type: "number",
      label: "Hackathons Attended",
      placeholder: "Number of previous hackathons",
      required: true,
      group: "Additional Information",
    },
    dietaryRestrictions: {
      type: "text",
      label: "Dietary Restrictions",
      placeholder: "Enter any dietary restrictions",
      required: false,
      group: "Additional Information",
    },
    specialAccommodations: {
      type: "text",
      label: "Special Accommodations",
      placeholder: "Enter any special accommodations",
      required: false,
      group: "Additional Information",
    },

    // --- Agreements ---
    agreeHackKUCode: {
      type: "checkbox",
      label: (
        <>
          I agree to the{" "}
          <Link
            href="/legal/code-of-conduct"
            className="underline"
            target="_blank">
            HackKU Code of Conduct
          </Link>
          .
        </>
      ),
      required: true,
      fullWidth: true,
      group: "Agreements",
    },
    photoWaiver: {
      type: "checkbox",
      label: (
        <>
          I certify that I am the participant (or parent/guardian if under 18)
          and consent to the terms of the{" "}
          <Link href="/legal/waiver" className="underline" target="_blank">
            HackKU Waiver / Photo Release
          </Link>
          .
        </>
      ),
      required: true,
      fullWidth: true,
      group: "Agreements",
    },
    agreeMLHCode: {
      type: "checkbox",
      label: (
        <>
          I agree to the{" "}
          <Link
            href="https://static.mlh.io/docs/mlh-code-of-conduct.pdf"
            className="underline"
            target="_blank">
            MLH Code of Conduct
          </Link>
          .
        </>
      ),
      required: true,
      fullWidth: true,
      group: "Agreements",
    },
    shareWithMLH: {
      type: "checkbox",
      label: (
        <>
          I authorize you to share my registration information with Major League
          Hacking in-line with the{" "}
          <Link
            href="https://github.com/MLH/mlh-policies/blob/main/privacy-policy.md"
            target="_blank"
            className="underline">
            MLH Privacy Policy
          </Link>
          .
        </>
      ),
      required: true,
      fullWidth: true,
      group: "Agreements",
    },
    receiveEmails: {
      type: "checkbox",
      label:
        "I authorize MLH and DEV to send me occasional emails about relevant events, career opportunities, and community announcements.",
      required: false,
      fullWidth: true,
      group: "Agreements",
    },
    shareEmailWithSponsors: {
      type: "checkbox",
      label:
        "I authorize HackKU to share my email with HackKU sponsors for marketing and promotional purposes.",
      required: false,
      fullWidth: true,
      group: "Agreements",
    },
  };

  const onSubmit = async (
    data: ParticipantRegistrationData,
    turnstileToken?: string,
  ) => {
    const submission = (async () => {
      let uploadedResumeUrl: string | undefined;

      // Support both direct File (from PdfUploadField) and FileList (fallback)
      const rawResume = data.resumeUrl as unknown;
      const file =
        rawResume instanceof File
          ? rawResume
          : (rawResume as FileList | undefined)?.[0];

      // Ensure we only process if a real file was selected
      if (file instanceof File) {
        const formData = new FormData();
        formData.append("file", file);

        const response = await fetch(
          `/api/upload?filename=${encodeURIComponent(file.name)}`,
          {
            method: "POST",
            body: formData,
          },
        );

        if (!response.ok) {
          throw new Error("File upload failed");
        }

        const result = await response.json();
        uploadedResumeUrl = result.downloadUrl;
      }

      // We replace the FileList object on the payload with the actual URL before submission
      const finalData = {
        ...data,
        currentSchool:
          data.currentSchool === "Other" && data.otherSchool
            ? data.otherSchool.trim()
            : data.currentSchool,
        otherSchool: undefined,
        resumeUrl: uploadedResumeUrl || undefined,
      };

      const registerResult = await registerUser(
        finalData,
        uploadedResumeUrl,
        "hacker",
        turnstileToken,
      );
      if (!registerResult.success) {
        throw new Error(registerResult.error);
      }

      clearClientCookie(draftCookieKey);
      // Invalidate Better Auth's JWE cookie cache so useSession() immediately reflects isRegistered: true.
      await authClient.getSession({
        query: { disableCookieCache: true },
      });
    })();

    toast.promise(submission, {
      loading: "Submitting registration...",
      success: (
        <div>
          Registration successful!
          {/* Please join our discord{" "}
          <a
            className="text-blue-500 font-bold"
            href={event.socials.discordInvite}>
            here
          </a>
          ! */}
        </div>
      ),
      error: (err) =>
        err instanceof Error
          ? err.message
          : "Registration failed. Please try again.",
    });

    try {
      await submission;
      window.location.replace("/");
    } catch {
      // Error toast is already displayed by toast.promise
    }
  };

  return (
    <Card className="max-w-3xl mx-auto mt-2 border-none shadow-none">
      <CardHeader className="bg-white">
        <CardTitle className="text-center text-xl py-4">
          {event.hackathonName} Registration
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
        <p className="pt-2 text-sm">
          You must be a student to attend, if you are a working professional and
          would like to volunteer, please contact us via{" "}
          <Link href={`mailto:${event.supportEmail}`} className="underline">
            {event.supportEmail}
          </Link>
          .
        </p>
        <p className="py-2 text-sm">
          We are excited to create with you in April! ❤️😁
        </p>
        {groupName ? (
          <Alert className="my-2">
            <AlertTitle>Group Registration: {groupName}</AlertTitle>
            <AlertDescription>
              You are registering as part of {groupName}. Any fields prefilled
              by your group leader are locked and cannot be edited.
            </AlertDescription>
          </Alert>
        ) : null}
        <hr />
      </CardHeader>

      <CardContent>
        <GenericForm
          schema={clientParticipantRegistrationSchema as never}
          config={formConfig}
          onSubmit={onSubmit}
          defaultValues={prefillData ?? undefined}
          lockedFields={lockedFields}
          draftCookieKey={draftCookieKey}
          submitLabel="Register!"
          turnstileAction={TURNSTILE_ACTIONS.registerParticipant}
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
