import type { EventSelect } from "@/db/schema";

export type ScheduleDay = {
  id: string;
  date: string | Date;
};

export type ScheduleEvent = EventSelect;
