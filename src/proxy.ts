import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { PORTAL_PATHS, isLegacyBlockedPath } from "@/lib/portalPaths";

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

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("X-XSS-Protection", "1; mode=block");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

function notFoundResponse(): NextResponse {
  return applySecurityHeaders(new NextResponse("Not Found", { status: 404 }));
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

  // Hide old predictable auth & superroot URLs with 404 (prevents scanner discovery & brute-force)
  if (isLegacyBlockedPath(pathname)) {
    return notFoundResponse();
  }

  // Determine whether this request targets Super Root surface
  const isSuperRootPanel =
    pathname === PORTAL_PATHS.superRoot || pathname.startsWith(`${PORTAL_PATHS.superRoot}/`);
  const isSuperRootLogin = pathname === PORTAL_PATHS.superRootLogin;
  const isSuperRootForgot = pathname === PORTAL_PATHS.superRootForgot;
  const isSuperRootSurface =
    isSuperRootPanel || isSuperRootLogin || isSuperRootForgot || pathname.startsWith("/api/superadmin");

  if (isSuperRootSurface) {
    const allowedIps = parseCsv(process.env.SUPERROOT_ALLOWED_IPS);
    if (allowedIps.length > 0 && (!clientIp || !allowedIps.includes(clientIp))) {
      return notFoundResponse();
    }
    const allowedCountries = parseCsv(process.env.SUPERROOT_ALLOWED_COUNTRIES).map((c) => c.toUpperCase());
    if (allowedCountries.length > 0 && (!clientCountry || !allowedCountries.includes(clientCountry))) {
      return notFoundResponse();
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

  // 1. Secret Super Root Login & Forgot Password Portals
  if (isSuperRootLogin) {
    if (session && session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL(PORTAL_PATHS.superRoot, request.url));
    }
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/superrootadminlogin";
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  if (isSuperRootForgot) {
    if (session && session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL(PORTAL_PATHS.superRoot, request.url));
    }
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/superrootadmin-forgot-password";
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  // 2. Secret Super Root Console (return 404 when unauthenticated — never reveal panel path)
  if (isSuperRootPanel) {
    if (!session || session.role !== "SUPER_ROOT_ADMIN") {
      return notFoundResponse();
    }
    const rewriteUrl = request.nextUrl.clone();
    const suffix = pathname.slice(PORTAL_PATHS.superRoot.length);
    rewriteUrl.pathname = `/superrootadmin${suffix}`;
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  // 3. Secret Admin Login & Forgot Password Portals
  if (pathname === PORTAL_PATHS.adminLogin) {
    if (session) {
      if (session.role === "SUPER_ROOT_ADMIN") {
        return NextResponse.redirect(new URL(PORTAL_PATHS.superRoot, request.url));
      }
      if (session.role === "ADMIN" || session.role === "SUPER_ADMIN") {
        return NextResponse.redirect(new URL("/admin", request.url));
      }
    }
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/adminlogin";
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  if (pathname === PORTAL_PATHS.adminForgot) {
    if (session && (session.role === "ADMIN" || session.role === "SUPER_ADMIN")) {
      return NextResponse.redirect(new URL("/admin", request.url));
    }
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/admin-forgot-password";
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  // 4. Secret Member Login / Register / Forgot Password Portals
  if (pathname === PORTAL_PATHS.memberLogin || pathname === PORTAL_PATHS.memberRegister) {
    if (session) {
      if (session.role === "SUPER_ROOT_ADMIN") {
        return NextResponse.redirect(new URL(PORTAL_PATHS.superRoot, request.url));
      }
      if (session.role === "ADMIN" || session.role === "SUPER_ADMIN") {
        return NextResponse.redirect(new URL("/admin", request.url));
      }
      return NextResponse.redirect(new URL("/member/dashboard", request.url));
    }
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = pathname === PORTAL_PATHS.memberLogin ? "/login" : "/register";
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  if (pathname === PORTAL_PATHS.memberForgot) {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = "/forgot-password";
    return applySecurityHeaders(NextResponse.rewrite(rewriteUrl));
  }

  // 5. Protect /member routes
  if (pathname.startsWith("/member")) {
    if (!session) {
      const loginUrl = new URL(PORTAL_PATHS.memberLogin, request.url);
      loginUrl.searchParams.set("redirect", pathname);
      return NextResponse.redirect(loginUrl);
    }
    if (session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL(PORTAL_PATHS.superRoot, request.url));
    }
  }

  // 6. Protect /admin routes (return 404 when unauthenticated so admin login URL is never disclosed)
  if (pathname.startsWith("/admin")) {
    if (session && session.role === "SUPER_ROOT_ADMIN") {
      return NextResponse.redirect(new URL(PORTAL_PATHS.superRoot, request.url));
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
              secure: isProd,
              sameSite: "lax",
              path: "/",
              maxAge: 60 * 60 * 12,
            });
            response.cookies.delete("sl_admin_session");
            response.cookies.delete("sl_impersonating");
            return response;
          }
        } catch {
          // Token invalid, fall through to 404
        }
      }

      return notFoundResponse();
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
    "/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg|logo-icon\\.png|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|map|woff2?|ttf)$).*)",
  ],
};
