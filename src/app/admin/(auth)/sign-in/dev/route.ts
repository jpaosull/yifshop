// Local development only: the link `pnpm admin dev-login` prints. It sets the admin cookie for a session that
// dev-login has already opened, then goes to /admin. Anywhere but development against a database on this
// machine (the same guard as the CLI), and for any request not addressed to this machine, it is a 404.
import { type NextRequest, NextResponse } from "next/server";
import { assertLocalDevelopmentHere } from "@/lib/auth/admin/dev-login";
import { adminCookieName } from "@/lib/auth/admin/session";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TOKEN = /^[A-Za-z0-9_-]{20,200}$/;

export function GET(request: NextRequest): Response {
  try {
    assertLocalDevelopmentHere();
  } catch {
    return new NextResponse(null, { status: 404 });
  }
  const url = request.nextUrl;
  const token = url.searchParams.get("token") ?? "";
  // The Host the browser sent, not url.hostname (which the dev server may fill in from its own address).
  const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
  if (!LOCAL_HOSTS.has(host) || !TOKEN.test(token)) {
    return new NextResponse(null, { status: 404 });
  }
  const response = NextResponse.redirect(new URL("/admin", url));
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(adminCookieName(), token, {
    httpOnly: true,
    secure: false,
    sameSite: "strict",
    path: "/",
    maxAge: 12 * 60 * 60,
  });
  return response;
}
