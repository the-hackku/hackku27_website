"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { authClient } from "@/lib/auth/auth-client";

function getSafeCallbackUrl(raw: string | null): string {
  if (raw?.startsWith("/") && !raw.startsWith("//")) {
    return raw;
  }
  return "/profile";
}

export function OTPVerify() {
  const searchParams = useSearchParams();
  const token = searchParams.get("otp");
  const email = searchParams.get("email");
  const callbackURL = getSafeCallbackUrl(searchParams.get("callbackURL"));
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  async function handleTokenVerification() {
    if (!(token && email)) {
      setErrorMessage("Invalid or missing verification details.");
      return;
    }

    setLoading(true);
    setErrorMessage("");

    const { error } = await authClient.signIn.emailOtp({
      email,
      otp: token,
    });

    if (error) {
      setLoading(false);
      setErrorMessage(
        "One-time code expired or invalid, please request a new one.",
      );
    } else {
      router.push(callbackURL);
    }
  }

  function handleReturnToSignIn() {
    router.push("/signin");
  }

  if (!(token && email)) {
    return <p className="text-red-500 mb-6">Invalid verification link.</p>;
  }

  return (
    <>
      {errorMessage !== "" ? (
        <div>
          <p className="text-red-500 mb-6 text-sm">{errorMessage}</p>
          <button
            type="button"
            onClick={handleReturnToSignIn}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-medium py-2.5 px-4 rounded-lg transition">
            Return to Sign In
          </button>
        </div>
      ) : loading ? (
        <p className="text-gray-600">Verifying your session...</p>
      ) : (
        <div>
          <p className="text-gray-600 mb-6">
            Click the button below to confirm your login for{" "}
            <span className="font-semibold">{email}</span>.
          </p>
          <button
            type="button"
            onClick={handleTokenVerification}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-medium py-2.5 px-4 rounded-lg transition">
            Confirm & Sign In
          </button>
        </div>
      )}
    </>
  );
}
