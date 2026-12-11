"use client";

import { format } from "date-fns";
import {
  AwardIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  FolderKanbanIcon,
  GavelIcon,
  LayoutDashboardIcon,
  LockIcon,
  RefreshCwIcon,
  ScrollTextIcon,
  TrophyIcon,
  UserCheckIcon,
  UsersIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { getJudgingAdminDashboardData } from "@/app/actions/judging/admin/dashboard";
import { JudgingPhaseIcon } from "@/components/judging/JudgingPhaseIcon";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type JudgingAdminDashboardData,
  PHASE_META,
} from "@/types/components/admin/judgingAdmin";
import { ActiveJudgesTab } from "./ActiveJudgesTab";
import { AuditLogsTab } from "./AuditLogsTab";
import { ChallengesTab } from "./ChallengesTab";
import { FinalsPanelsTab } from "./FinalsPanelsTab";
import { OverviewLifecycleTab } from "./OverviewLifecycleTab";
import { ProjectsModerationTab } from "./ProjectsModerationTab";
import { ResultsFinalistsTab } from "./ResultsFinalistsTab";

const AUTO_REFRESH_INTERVAL_SECONDS = 30;

const PAUSED_BADGE = <Badge variant="destructive">Paused</Badge>;
const VIEW_ONLY_BADGE = (
  <Badge variant="outline">
    <LockIcon data-icon="inline-start" />
    View Only
  </Badge>
);
const JUDGE_VIEW_LINK = <Link href="/judging" />;

interface AutoRefreshCountdownProps {
  enabled: boolean;
  isRefreshing: boolean;
  onRefresh(): void;
}

function AutoRefreshCountdown({
  enabled,
  isRefreshing,
  onRefresh,
}: AutoRefreshCountdownProps) {
  const [secondsUntilRefresh, setSecondsUntilRefresh] = useState(
    AUTO_REFRESH_INTERVAL_SECONDS,
  );
  const secondsRef = useRef(AUTO_REFRESH_INTERVAL_SECONDS);
  const isRefreshingRef = useRef(isRefreshing);
  isRefreshingRef.current = isRefreshing;

  useEffect(() => {
    secondsRef.current = AUTO_REFRESH_INTERVAL_SECONDS;
    setSecondsUntilRefresh(AUTO_REFRESH_INTERVAL_SECONDS);

    if (!enabled) {
      return;
    }

    const intervalId = window.setInterval(() => {
      if (isRefreshingRef.current) {
        return;
      }
      if (secondsRef.current <= 1) {
        secondsRef.current = AUTO_REFRESH_INTERVAL_SECONDS;
        setSecondsUntilRefresh(AUTO_REFRESH_INTERVAL_SECONDS);
        onRefresh();
      } else {
        secondsRef.current -= 1;
        setSecondsUntilRefresh(secondsRef.current);
      }
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [enabled, onRefresh]);

  if (!enabled) {
    return null;
  }

  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      Auto-refresh in {secondsUntilRefresh}s
    </span>
  );
}

interface JudgingAdminDashboardProps {
  initialData: JudgingAdminDashboardData;
}

export function JudgingAdminDashboard({
  initialData,
}: JudgingAdminDashboardProps) {
  const [data, setData] = useState<JudgingAdminDashboardData>(initialData);
  const [isRefreshing, startRefreshTransition] = useTransition();
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const [refreshCycle, setRefreshCycle] = useState(0);
  const isRefreshingRef = useRef<boolean>(false);

  useEffect(() => {
    setLastRefreshedAt(new Date());
  }, []);

  const refreshData = useCallback((): Promise<void> => {
    if (isRefreshingRef.current) {
      return Promise.resolve();
    }
    isRefreshingRef.current = true;
    setRefreshCycle((c) => c + 1);
    return new Promise<void>((resolve) => {
      startRefreshTransition(async () => {
        try {
          const nextData = await getJudgingAdminDashboardData();
          setData(nextData);
          setLastRefreshedAt(new Date());
        } catch {
          toast.error("Failed to refresh judging dashboard data.");
        } finally {
          isRefreshingRef.current = false;
          setRefreshCycle((c) => c + 1);
          resolve();
        }
      });
    });
  }, []);

  const { config, summary } = data.status;
  const { canManageJudging, canDisqualifyProjects } = data.permissions;
  const isAutoRefreshEnabled = config.phase !== "NOT_STARTED";

  const sponsorChallenges = useMemo(
    () => data.challenges.filter((c) => c.isSponsor),
    [data.challenges],
  );

  return (
    <div className="flex flex-col gap-6">
      {config.isRehearsal ? (
        <Alert className="border-amber-500/60 bg-amber-500/10 text-amber-950 dark:text-amber-100">
          <FlaskConicalIcon className="text-amber-600 dark:text-amber-400" />
          <AlertTitle className="font-semibold">
            Rehearsal Mode Active
          </AlertTitle>
          <AlertDescription>
            Real hackathon projects are completely hidden and protected. All
            activity uses synthetic demo projects and will be wiped when you
            exit rehearsal mode (audit logs will be{" "}
            {config.keepRehearsalLogs ? "kept" : "discarded"} on exit).
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <GavelIcon className="size-6 text-primary" />
            <h1 className="text-2xl font-bold tracking-tight">
              Judging Admin Dashboard
            </h1>
            <Badge variant={config.phase === "ENDED" ? "secondary" : "default"}>
              <JudgingPhaseIcon phase={config.phase} data-icon="inline-start" />
              {PHASE_META[config.phase].label}
            </Badge>
            {config.isPaused ? PAUSED_BADGE : null}
            {!canManageJudging ? VIEW_ONLY_BADGE : null}
          </div>
          <p className="text-sm text-muted-foreground">
            Last refreshed at{" "}
            {lastRefreshedAt ? format(lastRefreshedAt, "pp") : "—"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <AutoRefreshCountdown
            key={refreshCycle}
            enabled={isAutoRefreshEnabled}
            isRefreshing={isRefreshing}
            onRefresh={refreshData}
          />
          <Button
            variant="outline"
            disabled={isRefreshing}
            onClick={refreshData}>
            {isRefreshing ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <RefreshCwIcon data-icon="inline-start" />
            )}
            Refresh
          </Button>
          <Button
            variant="outline"
            nativeButton={false}
            render={JUDGE_VIEW_LINK}>
            <ExternalLinkIcon data-icon="inline-start" />
            Judge View
          </Button>
        </div>
      </div>

      <Tabs defaultValue="overview" className="flex-col gap-6">
        <TabsList className="flex h-auto w-fit max-w-full flex-wrap justify-start gap-1">
          <TabsTrigger value="overview">
            <LayoutDashboardIcon data-icon="inline-start" />
            Overview
          </TabsTrigger>
          <TabsTrigger value="judges">
            <UserCheckIcon data-icon="inline-start" />
            Judges ({data.activeJudges.length})
          </TabsTrigger>
          <TabsTrigger value="projects">
            <FolderKanbanIcon data-icon="inline-start" />
            Projects ({summary.totalProjects})
          </TabsTrigger>
          <TabsTrigger value="challenges">
            <AwardIcon data-icon="inline-start" />
            Challenges ({data.challenges.length})
          </TabsTrigger>
          <TabsTrigger value="results">
            <TrophyIcon data-icon="inline-start" />
            Results & Finalists
          </TabsTrigger>
          <TabsTrigger value="panels">
            <UsersIcon data-icon="inline-start" />
            Finals Panels ({data.panels.length})
          </TabsTrigger>
          <TabsTrigger value="logs">
            <ScrollTextIcon data-icon="inline-start" />
            Logs ({data.auditLogs.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <OverviewLifecycleTab
            status={data.status}
            capacity={data.capacity}
            canManage={canManageJudging}
            onMutated={refreshData}
          />
        </TabsContent>

        <TabsContent value="judges">
          <ActiveJudgesTab
            judges={data.activeJudges}
            allJudges={data.allJudges}
            rehearsalCandidates={data.rehearsalCandidates}
            sponsorChallenges={sponsorChallenges}
            isRehearsal={config.isRehearsal}
            canManage={canManageJudging}
            onMutated={refreshData}
          />
        </TabsContent>

        <TabsContent value="projects">
          <ProjectsModerationTab
            projects={data.projects}
            challenges={data.challenges}
            canManage={canManageJudging}
            canDisqualify={canDisqualifyProjects}
            onMutated={refreshData}
          />
        </TabsContent>

        <TabsContent value="challenges">
          <ChallengesTab
            challenges={data.challenges}
            projects={data.projects}
            phase={config.phase}
            canManage={canManageJudging}
            onMutated={refreshData}
          />
        </TabsContent>

        <TabsContent value="results">
          <ResultsFinalistsTab results={data.results} />
        </TabsContent>

        <TabsContent value="panels">
          <FinalsPanelsTab
            panels={data.panels}
            candidates={data.panelOptions.candidates}
            challenges={data.panelOptions.challenges}
            phase={config.phase}
            canManage={canManageJudging}
            onMutated={refreshData}
          />
        </TabsContent>

        <TabsContent value="logs">
          <AuditLogsTab logs={data.auditLogs} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
