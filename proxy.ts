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
      request.nextUrl.pathname.startsWith("/judging") ||
      request.nextUrl.pathname.startsWith("/admin")) &&
    !sessionCookie
  ) {
    return NextResponse.redirect(new URL("/signin", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/signin",
    "/signup",
    "/register",
    "/profile",
    "/judging",
    "/judging/:path*",
    "/admin",
    "/admin/:path*",
  ],
};
