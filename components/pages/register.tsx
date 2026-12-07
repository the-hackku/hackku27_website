import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RegistrationForm } from "@/components/forms/RegistrationForm";
import constants from "@/constants";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import type { RegistrationData } from "@/types/schemas/participantForm";

export async function Register() {
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session?.session) {
    redirect("/signin");
  }

  const user = await db.query.user.findFirst({
    where: { id: session.session.userId },
  });

  if (user && user.role.toLowerCase() !== "hacker") {
    redirect("/profile");
  }

  const participant = user?.isRegistered;

  if (participant) {
    redirect("/");
  }

  const prefillData = user?.prefillData as RegistrationData | null | undefined;

  return (
    <>
      {new Date() > new Date(constants.endDate) ? (
        <div className="flex flex-col items-center justify-center h-screen">
          <p>Registration is closed</p>
          <p>HackKU27 has ended. Thank you for participating!</p>
        </div>
      ) : (
        <RegistrationForm prefillData={prefillData} />
      )}
    </>
  );
}
