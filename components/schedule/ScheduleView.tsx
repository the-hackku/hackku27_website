"use client";
import * as React from "react";
import type { ScheduleDay, ScheduleEvent } from "@/components/schedule/types";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type ScheduleViewProps = {
  days: ScheduleDay[];
  events: ScheduleEvent[];
};

// Changes a Date (or string) to a string that looks like a date
// Also used to change all date variables to Central Time
function toDayKey(input: string | Date): string {
  const date = input instanceof Date ? input : new Date(input);

  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function formatDayTab(input: string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "America/Chicago",
  }).format(date);
}

//Takes in the Props from above and outputs the days
export function ScheduleView({ days, events }: ScheduleViewProps) {
  //Today's Date (Central)
  const todayKey = toDayKey(new Date());
  //Current Time In Central
  const timeNowKey = toDayKey(new Date());

  //
  const defaultDayId = React.useMemo(() => {
    const matchingToday = days.find((day) => toDayKey(day.date) === todayKey);
    return matchingToday?.id ?? days[0]?.id ?? "";
  }, [days, todayKey]);

  //selected day from react
  const [selectedDayId, setSelectedDayId] =
    React.useState<string>(defaultDayId);

  //in case there are no days in the ScheduleDay array
  if (days.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No schedule days available.
      </p>
    );
  }

  const happeningNow = events.filter(
    (event) =>
      toDayKey(event.startDate) <= timeNowKey &&
      timeNowKey <= toDayKey(event.endDate),
  );

  //the return function if there are days in the ScheduleDay array
  return (
    <div className="space-y-4">
      {/* checks for events that are happening now and displays them*/}
      <div className="w-full text-center">
        <p>
          Happening now:{" "}
          {happeningNow.map((event) => event.name).join(", ") ||
            "No events currently happening."}
        </p>
      </div>

      {/* 
        Placeholders for other stuff:
          - Category filter 
          - Add "dialouge" on click (more research :D)
      */}

      {/*for each item in the days array, make a new tab*/}
      <Tabs
        value={selectedDayId}
        onValueChange={setSelectedDayId}
        className="flex flex-col gap-4">
        <TabsList className="flex w-full flex-wrap justify-start overflow-visible group-data-horizontal/tabs:h-auto">
          {days.map((day) => {
            const isToday = toDayKey(day.date) === todayKey;

            return (
              <TabsTrigger
                key={day.id}
                value={day.id}
                className={
                  isToday
                    ? "font-semibold ring-3 ring-primary/40 box-shadow-2xl/50"
                    : undefined
                }>
                {formatDayTab(day.date)}
              </TabsTrigger>
            );
          })}
        </TabsList>

        {days.map((day) => {
          const dayKey = toDayKey(day.date);
          const dayEvents = events.filter(
            (event) => toDayKey(event.startDate) === dayKey,
          );

          {
            /*
            check how many events there are on a given day
            if there are 0, show that there are no events scheduled
            otherwise, list for each item happening on each day 
          */
          }
          return (
            <TabsContent key={day.id} value={day.id} className="space-y-2 pt-3">
              {dayEvents.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No events scheduled for this day.
                </p>
              ) : (
                <ul className="space-y-2">
                  {dayEvents.map((event) => (
                    <li
                      key={event.id}
                      className="rounded-lg border p-3 transition hover:bg-accent/50">
                      <div className="font-medium">{event.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {new Date(event.startDate).toLocaleTimeString([], {
                          hour: "numeric",
                          minute: "2-digit",
                          timeZone: "America/Chicago",
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </TabsContent>
          );
        })}
      </Tabs>
    </div>
  );
}
