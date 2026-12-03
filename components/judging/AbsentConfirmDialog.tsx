"use client";

import { UserXIcon } from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

interface AbsentConfirmDialogProps {
  projectName: string;
  location: string | null;
  disabled: boolean;
  isPending: boolean;
  onConfirm(): Promise<void>;
}

export function AbsentConfirmDialog({
  projectName,
  location,
  disabled,
  isPending,
  onConfirm,
}: AbsentConfirmDialogProps) {
  const [open, setOpen] = useState(false);

  const handleConfirm = async () => {
    await onConfirm();
    setOpen(false);
  };

  const tableText = location ? `Table ${location}` : "this table";

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full"
            disabled={disabled || isPending}
          />
        }>
        <UserXIcon data-icon="inline-start" />
        Mark Table Absent
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Confirm Table Is Empty?</AlertDialogTitle>
          <AlertDialogDescription>
            Are you certain no team members are present at {tableText} for{" "}
            <span className="font-semibold text-foreground">{projectName}</span>
            ? This releases your table lock so you can move to another project.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isPending}
            onClick={handleConfirm}>
            {isPending ? (
              <>
                <Spinner data-icon="inline-start" />
                Marking Absent...
              </>
            ) : (
              "Confirm Table Empty"
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
