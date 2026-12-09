"use client";

// Manual check-in form for the scanner page, written by Ameya.
// This is for when a hacker can't show their QR code (dead phone, didn't get the
// email, etc.). The volunteer searches for them by name or email, picks them from
// the dropdown, and checks them into whatever event is chosen at the top of the page.

import { debounce } from "lodash";
import { type RefObject, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { manualCheckIn, searchUsers } from "@/app/actions/admin";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  ComboboxValue,
} from "@/components/ui/combobox";

type UserResult = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
};

// Don't search until there are at least this many letters. One letter would match
// almost everyone and just slow the database down.
const MIN_QUERY_LENGTH = 2;

type ManualCheckinProps = {
  // Same ref the scanner page uses for its event dropdown. It's read when the
  // button is clicked, so it always uses whatever event is picked at that moment.
  selectedEventRef: RefObject<string | null>;
};

export default function ManualCheckin({
  selectedEventRef,
}: ManualCheckinProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UserResult[]>([]);
  const [selectedUser, setSelectedUser] = useState<UserResult | null>(null);
  const [message, setMessage] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const [isPending, startManualCheckInTransition] = useTransition();

  // Waits until the volunteer stops typing for 300ms before asking the server,
  // instead of sending a search for every single key press.
  const debouncedSearch = useMemo(
    () =>
      debounce(async (query: string) => {
        // Too short: keep the dropdown empty, like the task asked.
        if (query.length < MIN_QUERY_LENGTH) {
          setSearchResults([]);
          return;
        }

        try {
          setIsSearching(true);
          const results = await searchUsers(query);
          setSearchResults(results);
        } catch (error) {
          console.error("Search failed:", error);
          toast.error("User search failed.");
        } finally {
          setIsSearching(false);
        }
      }, 300),
    [],
  );

  // Runs every time the text in the search box changes.
  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    debouncedSearch(value);
  };

  const handleCheckIn = () => {
    const eventId = selectedEventRef.current;
    if (!(selectedUser && eventId)) {
      toast.error("Please select a user and event first.");
      return;
    }

    startManualCheckInTransition(() => {
      try {
        // toast.promise shows "Checking user in..." and then success or failure
        // on its own once the server answers.
        toast.promise(manualCheckIn(selectedUser.id, eventId), {
          loading: "Checking user in...",
          success: "Check-in successful!",
          error: "Manual check-in failed.",
        });
        // Clear the form so the volunteer is ready for the next person.
        setSelectedUser(null);
        setSearchQuery("");
        setSearchResults([]);
      } catch (error) {
        console.error("Manual check-in error:", error);
        setMessage("Something went wrong with manual check-in.");
      }
    });
  };

  return (
    <section className="mx-auto my-6 w-full max-w-3xl rounded-lg bg-white p-6 md:border md:shadow-sm">
      <h2 className="mb-4 text-center text-xl font-semibold">
        Manual Check-In
      </h2>
      <p className="mb-4 text-sm">
        Use this form to manually check a user in if they don’t have a QR code.
      </p>

      <div className="mb-6 flex flex-col gap-1">
        <span className="font-semibold">Search for a user:</span>
        {/* Built from the "popup" combobox example on the shadcn site: a button that
            opens a small panel with a search box and the list of matches inside it. */}
        <Combobox
          items={searchResults}
          // The server already decided what matches, so turn off the combobox's own
          // filtering or it would hide results that matched on email.
          filter={null}
          value={selectedUser}
          onValueChange={setSelectedUser}
          onInputValueChange={handleSearchChange}
          itemToStringLabel={(user: UserResult) =>
            `${user.firstName} ${user.lastName}`
          }
          // Compare people by ID, since a fresh search gives back new objects for the same person.
          isItemEqualToValue={(a: UserResult, b: UserResult) => a.id === b.id}>
          <ComboboxTrigger
            render={
              <Button
                type="button"
                variant="outline"
                className="w-full justify-between font-normal"
              />
            }>
            <ComboboxValue placeholder="Select a user" />
          </ComboboxTrigger>
          <ComboboxContent>
            <ComboboxInput
              showTrigger={false}
              placeholder="Search by name or email..."
            />
            {/* Only say "No users found" once a real search has happened. Before that
                the dropdown stays completely empty. */}
            {searchQuery.length >= MIN_QUERY_LENGTH ? (
              <ComboboxEmpty>
                {isSearching ? "Searching..." : "No users found."}
              </ComboboxEmpty>
            ) : null}
            <ComboboxList>
              {(user: UserResult) => (
                <ComboboxItem key={user.id} value={user}>
                  <div className="flex flex-col">
                    <span>
                      {user.firstName} {user.lastName}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {user.email}
                    </span>
                  </div>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
        <p className="text-xs text-gray-500">
          Type at least {MIN_QUERY_LENGTH} characters to start searching.
        </p>
      </div>

      <Button
        type="submit"
        onClick={handleCheckIn}
        disabled={isPending}
        className="w-full">
        {isPending ? "Checking in..." : "Check In Manually"}
      </Button>

      {message ? (
        <p className="mt-4 text-center font-medium">{message}</p>
      ) : null}
    </section>
  );
}
