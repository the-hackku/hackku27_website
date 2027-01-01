import { forbidden } from "next/navigation";
import { Suspense } from "react";
import { getAuthorizedSession } from "@/lib/auth/auth";

async function AdminAuthGate({ children }: { children: React.ReactNode }) {
  const session = await getAuthorizedSession({ skipCache: true });

  const role = session.session.role?.toLowerCase();
  if (role !== "admin" && role !== "writer" && role !== "volunteer") {
    forbidden();
  }

  return <>{children}</>;
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="container mx-auto max-w-7xl px-4 py-8">
      <Suspense fallback={<div>Loading...</div>}>
        <AdminAuthGate>{children}</AdminAuthGate>
      </Suspense>
    </div>
  );
}
