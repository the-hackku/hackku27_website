//import { redirect } from "next/navigation";
import { Suspense } from "react";
//import ScheduleGrid from "@/components/ScheduleGrid";
import { ScheduleView } from "@/components/schedule/ScheduleView";
// import BeginnerWorkshops from "@/components/BeginnerWorkshops";
import { db } from "@/lib/db";

export default async function SchedulePage() {
  "use cache";
  const days = [
    { id: "day 1", date: new Date("2027-04-02T00:00:00") },
    { id: "day 2", date: new Date("2027-04-03T00:00:00") },
    { id: "day 3", date: new Date("2027-04-04T00:00:00") },
  ];
  const events = await db.query.event.findMany({
    columns: {
      id: true,
      name: true,
      location: true,
      startDate: true,
      endDate: true,
      createdAt: true,
      updatedAt: true,
      description: true,
      type: true,
    },
  });

  //Convert date fields to ISO strings (so that they are serializable on the client)
  //const mainScheduleEvents = events.map((event) => ({
  //...event,
  //startDate: event.startDate.toISOString(),
  //endDate: event.endDate.toISOString(),
  //createdAt: event.createdAt.toISOString(),
  //updatedAt: event.updatedAt.toISOString(),
  //}));

  // //Decide how to identify "beginner workshops" vs. "normal" events.
  //const cutoffDate = new Date(constants.cutoffDate);

  // //Filter out beginner workshops
  //const beginnerWorkshops = formattedEvents.filter(
  //  (ev) => new Date(ev.startDate) < cutoffDate,
  //);

  //Filter out the rest (main schedule)
  //const mainScheduleEvents = formattedEvents.filter(
  //(ev) => new Date(ev.startDate) >= cutoffDate,
  //);

  //You could also filter by eventType, for instance:
  //const beginnerWorkshops = formattedEvents.filter(
  //(ev) => new Date(ev.startDate) < cutoffDate && ev.eventType === "WORKSHOPS",
  //);

  return (
    <div className="container mx-auto py-4">
      {/* Pass only the main schedule events to the big schedule */}
      {/* <BeginnerWorkshops schedule={beginnerWorkshops} /> */}
      {/* <hr className="my-8" /> */}
      <Suspense fallback={<div>Loading schedule...</div>}>
        <ScheduleView days={days} events={events} />
      </Suspense>
      {/* Pass only the "beginner" events to the simpler layout */}
    </div>
  );
}
