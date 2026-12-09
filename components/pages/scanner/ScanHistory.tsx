"use client";

// Scan history table for the scanner page, written by Ameya.
// Shows everyone who's been checked in (name, event, time) with an undo button on
// each row. Undo asks "are you sure?" first, since it's easy to tap by accident
// on a phone.
// The list itself lives in the scanner page, because new scans get added there.
// This component just shows it and tells the page when something should be undone.

import { Undo2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type ScanRecord = {
  id: string;
  name: string;
  eventName: string;
  successful: boolean;
  timestamp: string;
};

type ScanHistoryProps = {
  scans: ScanRecord[];
  onUndo(scan: ScanRecord): void;
};

export default function ScanHistory({ scans, onUndo }: ScanHistoryProps) {
  // There's only one dialog for the whole table, not one per row. These two values
  // tell it which row it's about and whether it's open.
  // They're kept separate on purpose: when the dialog closes it fades out for a moment,
  // and if the row were cleared right away the sentence would go blank during the fade.
  const [pendingUndo, setPendingUndo] = useState<ScanRecord | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const askToUndo = (scan: ScanRecord) => {
    setPendingUndo(scan);
    setDialogOpen(true);
  };

  const confirmUndo = () => {
    if (pendingUndo) {
      onUndo(pendingUndo);
    }
    setDialogOpen(false);
  };

  return (
    <section className="border-t bg-white">
      <div className="container mx-auto py-8">
        <h2 className="mb-4 text-lg font-bold">Scan History</h2>

        {scans.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No scans recorded yet!
          </p>
        ) : (
          // Fixed height so a long history scrolls inside this box instead of
          // stretching the whole page.
          <ScrollArea className="h-96 rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Time</TableHead>
                  {/* The undo column has no title on screen, but screen readers still
                      get one so the column makes sense. */}
                  <TableHead className="w-0">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {scans.map((scan) => (
                  <TableRow key={scan.id}>
                    <TableCell className="font-medium">{scan.name}</TableCell>
                    <TableCell>{scan.eventName}</TableCell>
                    <TableCell>
                      {new Date(scan.timestamp).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Undo check-in for ${scan.name}`}
                        onClick={() => askToUndo(scan)}>
                        <Undo2Icon />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollArea>
        )}
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Undo check-in?</DialogTitle>
            <DialogDescription>
              Are you sure you want to undo the check-in for {pendingUndo?.name}{" "}
              for the {pendingUndo?.eventName} event?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              Cancel
            </DialogClose>
            <Button type="button" variant="destructive" onClick={confirmUndo}>
              Undo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
