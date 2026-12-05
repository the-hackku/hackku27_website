import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { Suspense } from "react";
import { auth } from "@/lib/auth/auth";

async function AdminAuthGate({ children }: { children: React.ReactNode }) {
  const session = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
  });

  if (!session) {
    redirect("/signin");
  }

  const role = session.session.role?.toLowerCase();
  if (role !== "admin" && role !== "writer") {
    forbidden();
  }

  return <>{children}</>;
}

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Check if the user is an admin
  const session = await auth.api.getSession({
    headers: await headers(),
  });
  if (!session) {
    // Redirect to sign-in page if not authorized
    redirect("/signin");
  } else if (
    session.session.role !== "admin" &&
    session.session.role !== "volunteer"
  ) {
    // Redirect to sign-in page if not authorized
    forbidden();
  }

  // If authorized, render the children
  return (
    <div className="container mx-auto max-w-7xl px-4 py-8">
      <Suspense fallback={<div>Loading...</div>}>
        <AdminAuthGate>{children}</AdminAuthGate>
      </Suspense>
    </div>
  );
}
