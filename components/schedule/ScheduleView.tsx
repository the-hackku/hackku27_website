"use client";
import * as React from "react";
import type { ScheduleDay, ScheduleEvent } from "@/components/schedule/types";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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

function formatTime(input: string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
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
        className="flex flex-col gap-4 group-data-horizontal/tabs:h-auto w-column">
        <TabsList
          variant="line"
          className="flex w-full flex-wrap justify-start overflow-visible group-data-horizontal/tabs:h-auto">
          {days.map((day) => {
            return (
              <TabsTrigger key={day.id} value={day.id}>
                {formatDayTab(day.date)}
              </TabsTrigger>
            );
          })}
        </TabsList>

        {/* the padding at the top that shows the top border of the table thing 
        IGNORE FOR NOW*/}
        <div className="padding-top-10 padding-bottom-0 background-color-red height-10px" />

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
                    //Events on each day
                    <Card size="sm" key={event.id}>
                      <Dialog>
                        <DialogTrigger
                          render={
                            <Button>
                              <CardHeader>
                                {/*Event Title*/}
                                <CardTitle>{event.name}</CardTitle>
                                {/*Date*/}
                                <CardDescription>
                                  {formatTime(event.startDate)} -{" "}
                                  {formatTime(event.endDate)}
                                </CardDescription>
                                {/*Location*/}
                                <CardDescription>
                                  {event.location}
                                </CardDescription>
                              </CardHeader>
                            </Button>
                          }
                        />

                        {/*What appears when an event is clicked on*/}
                        <DialogContent>
                          <DialogTitle>{event.name}</DialogTitle>
                          <DialogHeader>
                            Time: {formatTime(event.startDate)} -{" "}
                            {formatTime(event.startDate)}
                          </DialogHeader>
                          <DialogDescription>
                            Location: {event.location}
                          </DialogDescription>
                          <DialogDescription>
                            Type: {event.type}
                          </DialogDescription>
                          <DialogDescription>
                            Description: {event.description}
                          </DialogDescription>
                        </DialogContent>
                      </Dialog>
                    </Card>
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
