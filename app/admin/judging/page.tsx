import { headers } from "next/headers";
import { Suspense } from "react";
import { getJudgingAdminDashboardData } from "@/app/actions/judging/admin/dashboard";
import { JudgingAdminDashboard } from "@/components/admin/judging/JudgingAdminDashboard";
import { JudgingAdminSkeleton } from "@/components/admin/judging/JudgingAdminSkeleton";
import { auth, hasPermissions } from "@/lib/auth/auth";

async function JudgingAdminPageContent() {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });
  await hasPermissions(session, { judging: ["view"] });

  const initialData = await getJudgingAdminDashboardData();

  return <JudgingAdminDashboard initialData={initialData} />;
}

export default function AdminJudgingPage() {
  return (
    <Suspense fallback={<JudgingAdminSkeleton />}>
      <JudgingAdminPageContent />
    </Suspense>
  );
}
