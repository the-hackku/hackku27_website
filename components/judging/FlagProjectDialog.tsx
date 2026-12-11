"use client";

import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectFlagType } from "@/db/schema";

const FLAG_TYPE_ITEMS: Array<{ label: string; value: ProjectFlagType }> = [
  { label: "Absent / Table Empty", value: "ABSENT" },
  { label: "Table Occupied (Non-Judge)", value: "TABLE_OCCUPIED" },
  { label: "Does Not Fit Challenge", value: "CHALLENGE_MISMATCH" },
  { label: "Inappropriate Content", value: "INAPPROPRIATE" },
  { label: "Suspected Cheating", value: "SUSPECTED_CHEATING" },
];

interface FlagProjectDialogProps {
  projectName: string;
  location: string | null;
  disabled: boolean;
  isPending: boolean;
  onConfirm(type: ProjectFlagType, reason: string): Promise<void>;
}

export function FlagProjectDialog({
  projectName,
  location,
  disabled,
  isPending,
  onConfirm,
}: FlagProjectDialogProps) {
  const [open, setOpen] = useState(false);
  const [flagType, setFlagType] = useState<ProjectFlagType>("ABSENT");
  const [reason, setReason] = useState("");
  const reasonId = useId();

  const handleConfirm = async () => {
    await onConfirm(flagType, reason);
    setOpen(false);
    setFlagType("ABSENT");
    setReason("");
  };

  const tableText = location ? `Table ${location}` : "this table";
  const willSkipProject =
    flagType !== "SUSPECTED_CHEATING" && flagType !== "CHALLENGE_MISMATCH";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setFlagType("ABSENT");
          setReason("");
        }
      }}>
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="destructive"
            className="min-h-11 w-full"
            disabled={disabled || isPending}
          />
        }>
        <TriangleAlertIcon data-icon="inline-start" />
        Report Current Project
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Report {projectName}?</DialogTitle>
          <DialogDescription>
            This sends an issue report to HackKU organizers for{" "}
            <span className="font-semibold text-foreground">{projectName}</span>{" "}
            at {tableText} — it does not bookmark the project for later.
          </DialogDescription>
        </DialogHeader>

        <FieldGroup>
          <Field>
            <FieldLabel>Issue Type</FieldLabel>
            <Select
              items={FLAG_TYPE_ITEMS}
              disabled={isPending}
              value={flagType}
              onValueChange={(value) => {
                if (value) {
                  setFlagType(value as ProjectFlagType);
                }
              }}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {FLAG_TYPE_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>

          <Alert>
            <InfoIcon />
            <AlertDescription>
              {willSkipProject
                ? "Submitting this report will skip the project and release your table lock so you can move to another table."
                : "Submitting this report will not skip the project. Your table lock will remain active so you can finish your evaluation."}
            </AlertDescription>
          </Alert>

          <Field>
            <FieldLabel htmlFor={reasonId}>Reason (optional)</FieldLabel>
            <Textarea
              id={reasonId}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Add any helpful details for organizers..."
              rows={3}
              maxLength={1000}
              disabled={isPending}
            />
          </Field>
        </FieldGroup>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={isPending}
            onClick={handleConfirm}>
            {isPending ? (
              <>
                <Spinner data-icon="inline-start" />
                Submitting Report...
              </>
            ) : (
              "Submit Report"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
