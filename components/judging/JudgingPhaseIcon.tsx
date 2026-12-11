import {
  AwardIcon,
  ClockIcon,
  FlagIcon,
  GavelIcon,
  type LucideProps,
  TrophyIcon,
  UserCheckIcon,
} from "lucide-react";
import type { JudgingPhase } from "@/db/schema";

interface JudgingPhaseIconProps extends LucideProps {
  phase: JudgingPhase;
}

export function JudgingPhaseIcon({ phase, ...props }: JudgingPhaseIconProps) {
  switch (phase) {
    case "NOT_STARTED":
      return <ClockIcon {...props} />;
    case "CHECK_IN":
      return <UserCheckIcon {...props} />;
    case "MAIN_EXPO":
      return <GavelIcon {...props} />;
    case "PODIUM":
      return <TrophyIcon {...props} />;
    case "FINALS":
      return <AwardIcon {...props} />;
    case "ENDED":
      return <FlagIcon {...props} />;
  }
}
