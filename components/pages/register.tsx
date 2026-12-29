import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RegistrationForm } from "@/components/forms/RegistrationForm";
import { VisitorForm } from "@/components/forms/VisitorForm";
import { GroupProgressTracker } from "@/components/group-registration/GroupProgressTracker";
import { auth } from "@/lib/auth/auth";
import { db } from "@/lib/db";
import { getUserActiveStudentGroup } from "@/lib/registration/groupQueries";
import { isRegistrationClosed } from "@/lib/registration/groupValidation";
import type { ParticipantRegistrationData } from "@/types/schemas/participantForm";

export async function Register() {
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session?.session) {
    redirect("/signin");
  }

  const [user, activeGroup] = await Promise.all([
    db.query.user.findFirst({
      where: { id: session.session.userId },
    }),
    getUserActiveStudentGroup(session.session.userId),
  ]);

  if (
    user &&
    user.role.toLowerCase() !== "hacker" &&
    user.role.toLowerCase() !== "visitor"
  ) {
    redirect("/profile");
  }

  const participant = user?.isRegistered;

  if (participant) {
    redirect("/");
  }

  const prefillData = user?.prefillData as
    | ParticipantRegistrationData
    | null
    | undefined;

  if (isRegistrationClosed()) {
    return (
      <div className="flex flex-col items-center justify-center h-screen">
        <p>Registration is closed</p>
        <p>HackKU27 has ended. Thank you for participating!</p>
      </div>
    );
  }

  if (activeGroup?.metadata.registrationType === "visiting") {
    return (
      <div className="flex w-full flex-col gap-4">
        <GroupProgressTracker
          stage="registration"
          requireApproval={activeGroup.metadata.requireApproval}
          className="px-2"
        />
        <VisitorForm
          userId={session.session.userId}
          prefillData={{
            firstName: prefillData?.firstName,
            lastName: prefillData?.lastName,
          }}
          groupName={activeGroup.name}
        />
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-4">
      {activeGroup ? (
        <GroupProgressTracker
          stage="registration"
          requireApproval={activeGroup.metadata.requireApproval}
          className="px-2"
        />
      ) : null}
      <RegistrationForm
        userId={session.session.userId}
        prefillData={prefillData}
        lockedFields={
          activeGroup?.metadata.registrationType === "participating"
            ? (activeGroup.metadata
                .prefilledQuestions as Partial<ParticipantRegistrationData>)
            : undefined
        }
        groupName={activeGroup?.name}
      />
    </div>
  );
}
