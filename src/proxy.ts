import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

const DEFAULT_FALLBACK_SECRET = "seoralink-default-jwt-secret-key-2026-auth";
const rawSecret = process.env.JWT_SECRET?.trim();
const isProd = process.env.NODE_ENV === "production";
const encodedKey = rawSecret
  ? new TextEncoder().encode(rawSecret)
  : isProd
  ? null
  : new TextEncoder().encode(DEFAULT_FALLBACK_SECRET);

function parseCsv(value?: string | null): string[] {
  if (!value) return [];
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

function getProxyClientIp(request: NextRequest): string {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const xff = request.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]?.trim() || "";
  return "";
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const clientIp = getProxyClientIp(request);
  const clientCountry = (
    request.headers.get("cf-ipcountry") ||
    request.headers.get("x-vercel-ip-country") ||
    ""
  ).toUpperCase().trim();

  // Fail closed in production if JWT_SECRET is not configured
  if (!encodedKey) {
    return NextResponse.json(
      { error: "Server security misconfiguration." },
      { status: 500 }
    );
  }

  // Global IP blocklist via environment variable (e.g. BLOCKED_IPS=113.108.53.118)
  const blockedIps = parseCsv(process.env.BLOCKED_IPS);
  if (clientIp && blockedIps.includes(clientIp)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  // Optional strict IP/Country allowlist for Super Root routes & APIs
  const isSuperRootSurface =
    pathname.startsWith("/superrootadmin") || pathname.startsWith("/api/superadmin");
  if (isSuperRootSurface) {
    const allowedIps = parseCsv(process.env.SUPERROOT_ALLOWED_IPS);
    if (allowedIps.length > 0 && (!clientIp || !allowedIps.includes(clientIp))) {
      return new NextResponse("Forbidden", { status: 403 });
    }
    const allowedCountries = parseCsv(process.env.SUPERROOT_ALLOWED_COUNTRIES).map((c) => c.toUpperCase());
    if (allowedCountries.length > 0 && (!clientCountry || !allowedCountries.includes(clientCountry))) {
      return new NextResponse("Forbidden", { status: 403 });
    }
  }

  // -------------------------------------------------------------------------
  // 0. CSRF & Cross-Origin Mutation Protection for State-Changing API Requests
  // -------------------------------------------------------------------------
  if (pathname.startsWith("/api/")) {
    const method = request.method.toUpperCase();
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      const origin = request.headers.get("origin");
      const host = request.headers.get("host");

      if (origin && host) {
        try {
          const originHost = new URL(origin).host;
          let appHost = "";
          if (process.env.NEXT_PUBLIC_APP_URL) {
            try {
              appHost = new URL(process.env.NEXT_PUBLIC_APP_URL).host;
            } catch {}
          }
          const isAllowed =
            originHost === host ||
            (appHost && originHost === appHost) ||
            originHost === "seoralink.com" ||
            originHost.endsWith(".seoralink.com") ||
            (!isProd && (originHost.includes("localhost") || originHost.includes("127.0.0.1")));

          if (!isAllowed) {
            console.warn(`[Security Alert] Blocked cross-origin mutation attempt from: ${origin} targeting: ${host}`);
            return NextResponse.json(
              { error: "Forbidden: Cross-origin API request rejected by security policy." },
              { status: 403 }
            );
          }
        } catch {
          return NextResponse.json(
            { error: "Malformed origin header in request." },
            { status: 400 }
          );
        }
      }
    }
  }

  const token = request.cookies.get("sl_session")?.value;

  let session: any = null;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, encodedKey, {
        algorithms: ["HS256"],
      });
      // Require pwv claim so legacy pre-patch tokens are immediately invalidated
      session = payload && typeof payload.pwv === "string" ? payload : null;
    } catch {
      session = null;
    }
  }

  // 1. Protect /superrootadmin routes (except /superrootadminlogin)
  if (pathname.startsWith("/superrootadmin") && pathname !== "/superrootadminlogin") {
    if (!session || session.role !== "SUPER_ROOT_ADMIN") {
      const superRootLoginUrl = new URL("/superrootadminlogin", request.url);
      return NextResponse.redirect(superRootLoginUrl);
    }
  }

  // 2. Prevent logged-in superrootadmin from hitting /superrootadminlogin
  if (pathname === "/superrootadminlogin") {
    if (session && session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL("/superrootadmin", request.url));
    }
  }

  // 3. Protect /member routes
  if (pathname.startsWith("/member")) {
    if (!session) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("redirect", pathname);
      return NextResponse.redirect(loginUrl);
    }
    if (session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL("/superrootadmin", request.url));
    }
  }

  // 4. Protect /admin routes (except /adminlogin)
  if (pathname.startsWith("/admin") && pathname !== "/adminlogin") {
    if (session && session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL("/superrootadmin", request.url));
    }

    if (!session || (session.role !== "ADMIN" && session.role !== "SUPER_ADMIN")) {
      const adminToken = request.cookies.get("sl_admin_session")?.value;
      if (adminToken) {
        try {
          const { payload: adminPayload } = await jwtVerify(adminToken, encodedKey, {
            algorithms: ["HS256"],
          });
          if (adminPayload && typeof adminPayload.pwv === "string" && (adminPayload.role === "ADMIN" || adminPayload.role === "SUPER_ADMIN")) {
            const response = NextResponse.redirect(request.nextUrl);
            response.cookies.set("sl_session", adminToken, {
              httpOnly: true,
              secure: process.env.NODE_ENV === "production",
              sameSite: "lax",
              path: "/",
              maxAge: 60 * 60 * 24 * 7,
            });
            response.cookies.delete("sl_admin_session");
            response.cookies.delete("sl_impersonating");
            return response;
          }
        } catch {
          // Token invalid, continue to redirect
        }
      }

      const adminLoginUrl = new URL("/adminlogin", request.url);
      return NextResponse.redirect(adminLoginUrl);
    }
  }

  // 5. Prevent logged-in users from hitting /login or /register
  if (pathname === "/login" || pathname === "/register") {
    if (session) {
      if (session.role === "SUPER_ROOT_ADMIN") {
        return NextResponse.redirect(new URL("/superrootadmin", request.url));
      }
      if (session.role === "ADMIN" || session.role === "SUPER_ADMIN") {
        return NextResponse.redirect(new URL("/admin", request.url));
      }
      return NextResponse.redirect(new URL("/member/dashboard", request.url));
    }
  }

  // 6. Prevent logged-in admins from hitting /adminlogin (redirect directly to /admin or /superrootadmin)
  if (pathname === "/adminlogin") {
    if (session) {
      if (session.role === "SUPER_ROOT_ADMIN") {
        return NextResponse.redirect(new URL("/superrootadmin", request.url));
      }
      if (session.role === "ADMIN" || session.role === "SUPER_ADMIN") {
        return NextResponse.redirect(new URL("/admin", request.url));
      }
    }
  }

  const response = NextResponse.next();
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("X-XSS-Protection", "1; mode=block");

  return response;
}

export default proxy;

export const config = {
  matcher: [
    "/member/:path*",
    "/admin/:path*",
    "/superrootadmin/:path*",
    "/superrootadmin",
    "/superrootadminlogin",
    "/login",
    "/register",
    "/adminlogin",
    "/api/:path*",
  ],
};
