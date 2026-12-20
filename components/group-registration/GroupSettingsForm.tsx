"use client";

import { Plus, Save, Trash2 } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { updateGroupRegistration } from "@/app/actions/groupRegistration/manage";
import { CountryCombobox } from "@/components/customui/CountrySelect";
import { PhoneInput } from "@/components/customui/PhoneInput";
import { predefinedSchools } from "@/components/forms/predefinedOptions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  type GroupRegistrationSummary,
  type GroupRegistrationType,
  PREFILLED_QUESTION_LABELS,
  type PrefilledQuestionKey,
  type PrefilledQuestions,
  SIGN_IN_PROVIDER_LABELS,
  type SupportedSignInProvider,
  supportedSignInProviderValues,
} from "@/types/schemas/groupRegistrationOrg";

const LEVEL_OF_STUDY_OPTIONS = [
  "High School",
  "Undergraduate",
  "Graduate",
  "Other",
] as const;

const ARRAY_PREFILLED_KEYS = new Set<PrefilledQuestionKey>(["major", "minor"]);

const SELECTABLE_PREFILLED_KEYS = (
  Object.keys(PREFILLED_QUESTION_LABELS) as PrefilledQuestionKey[]
).filter((key) => key !== "otherSchool");

function toLocalDatetimeInput(iso?: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function SchoolPrefillCombobox({
  value,
  onChange,
}: {
  value: string;
  onChange(nextValue: string): void;
}) {
  const inputId = useId();
  const anchor = useComboboxAnchor();

  return (
    <Combobox
      items={predefinedSchools}
      value={value}
      onValueChange={(val) => {
        onChange(typeof val === "string" ? val : "");
      }}>
      <div ref={anchor} className="w-full max-w-md">
        <ComboboxInput
          id={inputId}
          placeholder="Search for your school..."
          className="bg-white"
        />
      </div>
      <ComboboxContent anchor={anchor} className="bg-white">
        <ComboboxEmpty>No schools found.</ComboboxEmpty>
        <ComboboxList>
          {(item) => (
            <ComboboxItem
              key={item.value}
              value={item.value}
              className="bg-white">
              {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
        <div className="border-t border-slate-100 p-1">
          <ComboboxItem
            value="Other"
            className="cursor-pointer font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900">
            Other / Not Listed
          </ComboboxItem>
        </div>
      </ComboboxContent>
    </Combobox>
  );
}

interface GroupSettingsFormProps {
  group: GroupRegistrationSummary;
  onUpdated?(): void;
}

export function GroupSettingsForm({
  group,
  onUpdated,
}: GroupSettingsFormProps) {
  const [name, setName] = useState(group.name);
  const [registrationType, setRegistrationType] =
    useState<GroupRegistrationType>(group.metadata.registrationType);
  const [requiredSignInProvider, setRequiredSignInProvider] = useState<string>(
    group.metadata.requiredSignInProvider ?? "none",
  );
  const [allowedEmailDomain, setAllowedEmailDomain] = useState(
    group.metadata.allowedEmailDomain ?? "",
  );
  const [visitStartTimeLocal, setVisitStartTimeLocal] = useState(() =>
    toLocalDatetimeInput(group.metadata.visitStartTime),
  );
  const [headCountInput, setHeadCountInput] = useState(() =>
    group.metadata.headCount !== undefined
      ? String(group.metadata.headCount)
      : "",
  );
  const [requireApproval, setRequireApproval] = useState(
    Boolean(group.metadata.requireApproval),
  );
  const [prefilled, setPrefilled] = useState<Record<string, unknown>>(() => ({
    ...(group.metadata.prefilledQuestions ?? {}),
  }));
  const [nextFieldKey, setNextFieldKey] = useState<string>("");
  const [isPending, startTransition] = useTransition();

  const hasStudentMembers = group.members.length > 0;
  const registeredMemberCount = group.members.filter(
    (m) => m.isRegistered,
  ).length;
  const activePrefilledKeys = (
    Object.keys(prefilled) as PrefilledQuestionKey[]
  ).filter((key) =>
    key === "otherSchool" ? prefilled.currentSchool === "Other" : true,
  );
  const availableFieldKeys = SELECTABLE_PREFILLED_KEYS.filter(
    (key) => !(key in prefilled),
  );

  const handleAddPrefilledField = () => {
    if (!nextFieldKey || nextFieldKey in prefilled) {
      return;
    }
    const key = nextFieldKey as PrefilledQuestionKey;
    let initialValue: unknown = "";
    if (ARRAY_PREFILLED_KEYS.has(key)) {
      initialValue = [];
    } else if (key === "levelOfStudy") {
      initialValue = "High School";
    }
    setPrefilled((prev) => ({ ...prev, [key]: initialValue }));
    setNextFieldKey("");
  };

  const handleRemovePrefilledField = (key: PrefilledQuestionKey) => {
    setPrefilled((prev) => {
      const next = { ...prev };
      delete next[key];
      if (key === "currentSchool") {
        delete next.otherSchool;
      }
      return next;
    });
  };

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const trimmedDomain = allowedEmailDomain.trim().toLowerCase();
      const visitIso = visitStartTimeLocal
        ? new Date(visitStartTimeLocal).toISOString()
        : null;
      const trimmedHeadCount = headCountInput.trim();
      const parsedHeadCount = trimmedHeadCount
        ? Number.parseInt(trimmedHeadCount, 10)
        : null;

      const cleanedPrefilled: PrefilledQuestions = {};
      if (registrationType === "participating") {
        for (const [key, rawVal] of Object.entries(prefilled)) {
          if (rawVal !== undefined && rawVal !== "") {
            (cleanedPrefilled as Record<string, unknown>)[key] = rawVal;
          }
        }
      }

      const result = await updateGroupRegistration(group.id, {
        name: name.trim(),
        registrationType,
        requiredSignInProvider:
          requiredSignInProvider === "none"
            ? null
            : (requiredSignInProvider as SupportedSignInProvider),
        allowedEmailDomain: trimmedDomain ? trimmedDomain : null,
        visitStartTime: visitIso,
        headCount: parsedHeadCount,
        requireApproval,
        prefilledQuestions:
          registrationType === "participating" &&
          Object.keys(cleanedPrefilled).length > 0
            ? cleanedPrefilled
            : null,
      });

      if (!result.success) {
        toast.error(result.error);
        return;
      }

      const propagated = result.data.propagatedCount;
      toast.success(
        propagated > 0
          ? `Settings saved and propagated to ${propagated} registered member${propagated === 1 ? "" : "s"}.`
          : "Group settings saved.",
      );
      onUpdated?.();
    });
  };

  return (
    <Card>
      <form onSubmit={handleSave}>
        <CardHeader>
          <CardTitle>Group Settings</CardTitle>
          <CardDescription>
            Configure eligibility rules, registration cutoff, and locked form
            answers.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6 pt-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={`group-name-${group.id}`}>
                Group Name
              </FieldLabel>
              <Input
                id={`group-name-${group.id}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </Field>

            <Field>
              <FieldLabel>Registration Type</FieldLabel>
              <ToggleGroup
                value={[registrationType]}
                onValueChange={(vals) => {
                  const next = vals[0] as GroupRegistrationType | undefined;
                  if (next) {
                    setRegistrationType(next);
                  }
                }}
                disabled={hasStudentMembers}
                variant="outline"
                className="flex flex-wrap">
                <ToggleGroupItem value="participating">
                  Participating
                </ToggleGroupItem>
                <ToggleGroupItem value="visiting">Visiting</ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {hasStudentMembers
                  ? "Registration type cannot be changed while student members belong to this group."
                  : "Participating groups complete the full hacker registration form; visiting groups complete the shortened visitor form."}
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel>Required Sign-In Provider</FieldLabel>
              <Select
                value={requiredSignInProvider}
                onValueChange={(val) =>
                  setRequiredSignInProvider(val ?? "none")
                }>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Any sign-in provider" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="none">Any sign-in provider</SelectItem>
                    {supportedSignInProviderValues.map((provider) => (
                      <SelectItem key={provider} value={provider}>
                        {SIGN_IN_PROVIDER_LABELS[provider]}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                When set, students signing in via the invite link will only see
                this provider (all other providers including email will be
                hidden).
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor={`group-domain-${group.id}`}>
                Allowed Email Domain (Optional)
              </FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <InputGroupText>@</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id={`group-domain-${group.id}`}
                  placeholder="ku.edu"
                  value={allowedEmailDomain}
                  onChange={(e) => setAllowedEmailDomain(e.target.value)}
                />
              </InputGroup>
              <FieldDescription>
                Enter everything after the &ldquo;@&rdquo; (e.g.,{" "}
                <code>ku.edu</code> or <code>home.ku.edu</code>). Leave blank to
                allow any domain.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor={`group-headcount-${group.id}`}>
                Head Count / Member Cap (Optional)
              </FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id={`group-headcount-${group.id}`}
                  type="number"
                  min={1}
                  step={1}
                  placeholder="Unlimited"
                  value={headCountInput}
                  onChange={(e) => setHeadCountInput(e.target.value)}
                />
                {headCountInput ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setHeadCountInput("")}>
                    Clear
                  </Button>
                ) : null}
              </div>
              <FieldDescription>
                Maximum number of student members allowed in this group. Group
                managers are not included in this count.
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor={`group-cutoff-${group.id}`}>
                Visit Start / Join Cutoff Time (Optional)
              </FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id={`group-cutoff-${group.id}`}
                  type="datetime-local"
                  value={visitStartTimeLocal}
                  onChange={(e) => setVisitStartTimeLocal(e.target.value)}
                />
                {visitStartTimeLocal ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setVisitStartTimeLocal("")}>
                    Clear
                  </Button>
                ) : null}
              </div>
              <FieldDescription>
                After this timestamp, no new students will be able to join using
                this group&apos;s link.
              </FieldDescription>
            </Field>

            <Field>
              <div className="flex items-center justify-between gap-4 rounded-md border p-3">
                <div className="flex flex-col gap-0.5">
                  <FieldLabel htmlFor={`group-approval-${group.id}`}>
                    Require Approval to Join
                  </FieldLabel>
                  <FieldDescription>
                    Students must request approval after signing in. Once
                    approved by a manager or admin, they can refresh or revisit
                    the link to continue.
                  </FieldDescription>
                </div>
                <Switch
                  id={`group-approval-${group.id}`}
                  checked={requireApproval}
                  onCheckedChange={setRequireApproval}
                />
              </div>
            </Field>
          </FieldGroup>

          {registrationType === "participating" ? (
            <>
              <Separator />
              <div className="flex flex-col gap-4">
                <div>
                  <h3 className="text-sm font-semibold">
                    Prefilled & Locked Registration Questions
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Values set here are pre-populated and locked on the
                    registration form for all members of this group.
                  </p>
                </div>

                {registeredMemberCount > 0 && activePrefilledKeys.length > 0 ? (
                  <Alert>
                    <AlertTitle>Retroactive Sync Enabled</AlertTitle>
                    <AlertDescription>
                      Saving changes will automatically update these locked
                      fields on all {registeredMemberCount} already-registered
                      member{registeredMemberCount === 1 ? "" : "s"}.
                    </AlertDescription>
                  </Alert>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={nextFieldKey}
                    onValueChange={(val) => setNextFieldKey(val ?? "")}>
                    <SelectTrigger className="w-64">
                      <SelectValue placeholder="Choose a field to lock..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {availableFieldKeys.map((key) => (
                          <SelectItem key={key} value={key}>
                            {PREFILLED_QUESTION_LABELS[key]}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!nextFieldKey}
                    onClick={handleAddPrefilledField}>
                    <Plus data-icon="inline-start" />
                    Add Locked Field
                  </Button>
                </div>

                {activePrefilledKeys.length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {activePrefilledKeys.map((key) => {
                      const val = prefilled[key];
                      return (
                        <div
                          key={key}
                          className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex flex-1 flex-col gap-1.5">
                            <span className="text-sm font-medium">
                              {PREFILLED_QUESTION_LABELS[key]}
                            </span>

                            {key === "currentSchool" ? (
                              <SchoolPrefillCombobox
                                value={String(val ?? "")}
                                onChange={(next) =>
                                  setPrefilled((prev) => {
                                    const updated: Record<string, unknown> = {
                                      ...prev,
                                      currentSchool: next,
                                    };
                                    if (next === "Other") {
                                      if (!("otherSchool" in updated)) {
                                        updated.otherSchool = "";
                                      }
                                    } else {
                                      delete updated.otherSchool;
                                    }
                                    return updated;
                                  })
                                }
                              />
                            ) : key === "countryOfResidence" ? (
                              <div className="w-full max-w-md">
                                <CountryCombobox
                                  value={String(val ?? "")}
                                  onChange={(next) =>
                                    setPrefilled((prev) => ({
                                      ...prev,
                                      countryOfResidence: next ?? "",
                                    }))
                                  }
                                />
                              </div>
                            ) : key === "chaperonePhoneNumber" ? (
                              <div className="w-full max-w-md">
                                <PhoneInput
                                  value={String(val ?? "")}
                                  onChange={(next) =>
                                    setPrefilled((prev) => ({
                                      ...prev,
                                      chaperonePhoneNumber: next ?? "",
                                    }))
                                  }
                                  className="w-full bg-white text-base"
                                />
                              </div>
                            ) : key === "levelOfStudy" ? (
                              <Select
                                value={String(val ?? "")}
                                onValueChange={(next) =>
                                  setPrefilled((prev) => ({
                                    ...prev,
                                    [key]: next ?? "",
                                  }))
                                }>
                                <SelectTrigger className="w-full max-w-xs">
                                  <SelectValue placeholder="Select level..." />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    {LEVEL_OF_STUDY_OPTIONS.map((opt) => (
                                      <SelectItem key={opt} value={opt}>
                                        {opt}
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            ) : ARRAY_PREFILLED_KEYS.has(key) ? (
                              <Input
                                value={
                                  Array.isArray(val)
                                    ? val.join(", ")
                                    : String(val ?? "")
                                }
                                placeholder="Comma-separated values"
                                onChange={(e) =>
                                  setPrefilled((prev) => ({
                                    ...prev,
                                    [key]: e.target.value
                                      .split(",")
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                  }))
                                }
                              />
                            ) : (
                              <Input
                                value={String(val ?? "")}
                                onChange={(e) =>
                                  setPrefilled((prev) => ({
                                    ...prev,
                                    [key]: e.target.value,
                                  }))
                                }
                              />
                            )}
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemovePrefilledField(key)}
                            aria-label={`Remove ${PREFILLED_QUESTION_LABELS[key]}`}>
                            <Trash2 />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
        </CardContent>
        <CardFooter className="border-t pt-4">
          <Button type="submit" disabled={isPending}>
            {isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Save data-icon="inline-start" />
            )}
            Save Settings
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
