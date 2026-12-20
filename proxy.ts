import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

export default function proxy(request: NextRequest) {
  const sessionCookie = getSessionCookie(request);

  if (
    request.nextUrl.pathname === "/signin" ||
    request.nextUrl.pathname === "/register/group" ||
    request.nextUrl.pathname.startsWith("/register/group/")
  ) {
    return NextResponse.next();
  }
  if (
    (request.nextUrl.pathname === "/register" ||
      request.nextUrl.pathname === "/profile" ||
      request.nextUrl.pathname.startsWith("/group-registrations") ||
      request.nextUrl.pathname.startsWith("/judging") ||
      request.nextUrl.pathname.startsWith("/admin")) &&
    !sessionCookie
  ) {
    const signInUrl = new URL("/signin", request.url);
    const callbackPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;
    signInUrl.searchParams.set("callbackURL", callbackPath);
    return NextResponse.redirect(signInUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/signin",
    "/signup",
    "/register",
    "/profile",
    "/group-registrations",
    "/group-registrations/:path*",
    "/judging",
    "/judging/:path*",
    "/admin",
    "/admin/:path*",
  ],
};
