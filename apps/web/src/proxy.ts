import { NextResponse, type NextRequest } from "next/server";

/**
 * Sends a browser without a sign-in cookie to the sign-in page before any page renders (P07-M01).
 * This only checks that the cookie is present: the API checks it on every request, and a page whose
 * sign-in has ended is sent to sign in when the API answers 401 (AccountProvider).
 */
export function proxy(request: NextRequest) {
  if (request.cookies.has("kinetics_session")) return NextResponse.next();
  const url = request.nextUrl.clone();
  const next = `${url.pathname}${url.search}`;
  url.pathname = "/signin";
  url.search = next === "/" ? "" : `?next=${encodeURIComponent(next)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Every page except sign-in, first-run setup and the device enrollment page (P07-M04); never the API (/v1), Next's own files or icons.
  matcher: ["/((?!v1/|signin|setup|enroll$|_next/|favicon\\.ico|.*\\.(?:png|svg|webp|ico|txt)$).*)"],
};
