"use client";

// Scanner page (/scanner), refactored by Ameya.
// Volunteers pick an event at the top, then scan a hacker's QR code. The box behind the
// camera flashes a colour so they know right away how it went:
//   green  = checked in
//   yellow = needs a human to look (no event picked, or a high school student)
//   red    = something went wrong (bad code, already checked in, etc.)
// The manual check-in form and the scan history table used to live in this file too,
// but I moved them into components/pages/scanner/ so this page only deals with scanning.

import { useEffect, useRef, useState, useTransition } from "react";
import { fetchScanHistory, validateQrCode } from "@/app/actions/admin";
import { fetchEvents } from "@/app/actions/events";
import ManualCheckin from "@/components/pages/scanner/ManualCheckin";
import ScanHistory, {
  type ScanRecord,
} from "@/components/pages/scanner/ScanHistory";
import ScannerComponent from "@/components/ScannerComponent";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export default function ScannerPage() {
  // This holds a Tailwind class (like "bg-green-600") instead of a plain colour name,
  // so it can go straight into className. That's what let me get rid of the inline styles.
  const [backgroundColor, setBackgroundColor] = useState("bg-inherit");
  const [validationResult, setValidationResult] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [, startTransition] = useTransition();
  const [events, setEvents] = useState<
    { id: string; name: string; startDate: Date }[]
  >([]);
  const [scanHistory, setScanHistory] = useState<ScanRecord[]>([]);

  // The ID of the event picked in the dropdown. It's a ref instead of state on purpose:
  // the camera code can hang on to an old copy of handleScanResult, and an old copy
  // would still see the old state value. A ref is always the latest value.
  // ManualCheckin gets this same ref so both sections use the same event.
  const selectedEventRef = useRef<string | null>(null);

  const errorSound = useRef<HTMLAudioElement | null>(null);
  const successSound = useRef<HTMLAudioElement | null>(null);

  // Load the event list (for the dropdown) and past scans (for the table) when the page opens.
  useEffect(() => {
    async function initializeData() {
      const [eventsList, history] = await Promise.all([
        fetchEvents(),
        fetchScanHistory(),
      ]);
      setEvents(
        eventsList.map((evt) => ({
          ...evt,
          startDate: new Date(evt.startDate),
        })),
      );
      setScanHistory(history);
    }
    initializeData();
  }, []);

  // The sounds have to be loaded in here: Next.js also renders this page on the server
  // first, and the server doesn't have the browser's Audio object.
  useEffect(() => {
    errorSound.current = new Audio("/sounds/error.mp3");
    successSound.current = new Audio("/sounds/success.mp3");
  }, []);

  // Clears the coloured result so the volunteer can scan the next person.
  const resetScreen = () => {
    setBackgroundColor("bg-inherit");
    setValidationResult(null);
    setIsProcessing(false);
  };

  const handleScanResult = (scannedCode: string) => {
    const selectedEvent = selectedEventRef.current;

    if (!selectedEvent) {
      errorSound.current?.play();
      setIsProcessing(false);
      setLoading(false);
      setValidationResult("Please select an event.");
      setBackgroundColor("bg-yellow-400");
      return;
    }

    // The camera can read the same QR code several times a second, so once we're
    // handling one scan we ignore the rest until the volunteer taps to reset.
    if (!isProcessing) {
      setIsProcessing(true);
      setLoading(true);

      startTransition(async () => {
        const result = await validateQrCode(scannedCode, selectedEvent);

        if (result.success) {
          if (result.isHighSchoolStudent) {
            // High schoolers need a chaperone with them, so this shows yellow with the
            // chaperone's name instead of a plain "Welcome", and the volunteer can double check.
            setBackgroundColor("bg-yellow-400");
            errorSound.current?.play();
            setValidationResult(
              `HS Student: ${result.name} - Chaperone: ${result.chaperoneInfo?.chaperoneName}`,
            );
          } else {
            setBackgroundColor("bg-green-600");
            successSound.current?.play();
            setValidationResult(`Welcome ${result.name}!`);

            // Add it to the history table right away, so the volunteer doesn't
            // have to refresh the page to see it.
            setScanHistory((prevHistory) => [
              ...prevHistory,
              {
                id: result.id,
                name: result.name || "Unknown User",
                eventName: selectedEventRef.current || "Unknown Event",
                successful: true,
                timestamp: new Date().toISOString(),
              },
            ]);
          }
        } else {
          setBackgroundColor("bg-red-600");
          errorSound.current?.play();
          setValidationResult(result.message || "Invalid QR code.");
        }

        setLoading(false);
      });
    }
  };

  const handleEventChange = (eventId: string | null) => {
    selectedEventRef.current = eventId;
  };

  const handleUndo = (scan: ScanRecord) => {
    // TODO: call an undo server action to delete this check-in from the database.
    // There isn't one yet, so for now the row only disappears from this screen.
    setScanHistory((prev) => prev.filter((s) => s.id !== scan.id));
  };

  return (
    <div className="flex min-h-screen flex-col">
      <Select onValueChange={handleEventChange}>
        <SelectTrigger
          className={cn(selectedEventRef.current === null && "bg-yellow-200")}>
          <SelectValue placeholder="Select an event" />
        </SelectTrigger>
        <SelectContent>
          {events.map((event) => (
            <SelectItem key={event.id} value={event.id}>
              {event.startDate.toLocaleDateString("en-US", {
                weekday: "short",
              })}
              : {event.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <div
        className={cn(
          "container relative mx-auto min-h-[60vh] flex-1 py-8 transition-colors duration-500 ease-in-out",
          backgroundColor,
        )}>
        <div className="space-y-4">
          {/* Hide the camera (but keep it running) while a result is on screen. */}
          <div className={isProcessing ? "opacity-0" : "opacity-100"}>
            <ScannerComponent
              onScanResult={handleScanResult}
              isProcessing={isProcessing}
            />
          </div>

          {validationResult || loading ? (
            <div className="absolute top-1/2 left-1/2 z-10 -translate-x-1/2 -translate-y-1/2 text-center">
              {loading ? (
                "Validating..."
              ) : (
                <>
                  <p className="mb-4 text-2xl font-bold">{validationResult}</p>
                  <p>Click anywhere to scan again.</p>
                </>
              )}
            </div>
          ) : null}
        </div>

        {/* This used to be a clickable div around the whole section, which screen readers
            and keyboards can't use properly. Now it's a real button with no look of its own,
            stretched over the scanner box (absolute inset-0). It only shows up while a result
            is on screen, so taps don't do anything before something has been scanned. */}
        {validationResult !== null ? (
          <button
            type="button"
            aria-label="Dismiss result and scan again"
            onClick={resetScreen}
            className="absolute inset-0 z-20 cursor-pointer"
          />
        ) : null}
      </div>

      <ManualCheckin selectedEventRef={selectedEventRef} />

      <ScanHistory scans={scanHistory} onUndo={handleUndo} />
    </div>
  );
}
