import { redirect } from "next/navigation";
import { getAuthorizedSession } from "@/lib/auth/auth";

export default async function ScannerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  try {
    await getAuthorizedSession({ skipCache: true }, { checkins: ["perform"] });
  } catch {
    redirect("/signin");
  }

  return (
    <div className="container mx-auto max-w-7xl px-4 py-8">{children}</div>
  );
}

export const instant = false;
