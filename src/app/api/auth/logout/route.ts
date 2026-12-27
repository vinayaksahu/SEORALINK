import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { verifySessionToken } from "@/lib/auth";
import { PORTAL_PATHS } from "@/lib/portalPaths";

function getSafeRedirectTarget(redirectParam: string | null, isAdmin: boolean, isSuperRoot: boolean, referer: string): string {
  if (isSuperRoot || redirectParam === PORTAL_PATHS.superRootLogin || referer.includes(PORTAL_PATHS.superRoot)) {
    return PORTAL_PATHS.superRootLogin;
  }
  if (isAdmin || redirectParam === PORTAL_PATHS.adminLogin || referer.includes("/admin")) {
    return PORTAL_PATHS.adminLogin;
  }
  if (redirectParam && redirectParam.startsWith("/") && !redirectParam.startsWith("//") && !redirectParam.includes("\\")) {
    return redirectParam;
  }
  return PORTAL_PATHS.memberLogin;
}

async function handleLogout(req: Request) {
  const cookieStore = await cookies();
  const token = cookieStore.get("sl_session")?.value;
  const payload = token ? await verifySessionToken(token) : null;
  const isAdmin = payload?.role === "ADMIN" || payload?.role === "SUPER_ADMIN";
  const isSuperRoot = payload?.role === "SUPER_ROOT_ADMIN";

  cookieStore.delete("sl_session");
  cookieStore.delete("sl_admin_session");
  cookieStore.delete("sl_super_session");
  cookieStore.delete("sl_impersonating");

  const url = new URL(req.url);
  const target = getSafeRedirectTarget(
    url.searchParams.get("redirect"),
    isAdmin,
    isSuperRoot,
    req.headers.get("referer") || ""
  );

  const accept = req.headers.get("accept") || "";
  if (accept.includes("application/json") && !accept.includes("text/html")) {
    return NextResponse.json({
      success: true,
      message: "Logged out successfully",
      redirectUrl: target,
    });
  }

  return NextResponse.redirect(`${url.origin}${target}`, { status: 303 });
}

export async function POST(req: Request) {
  return handleLogout(req);
}

export async function GET(req: Request) {
  return handleLogout(req);
}
