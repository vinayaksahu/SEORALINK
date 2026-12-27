/**
 * Centralized, non-guessable portal paths for SEORALINK.
 * Override any path in Vercel Environment Variables without changing code.
 * Legacy predictable paths (/login, /register, /forgot-password, /adminlogin,
 * /superrootadminlogin, /superrootadmin) return 404 from src/proxy.ts.
 */
function normalizePath(raw: string | undefined, fallback: string): string {
  const val = (raw || "").trim();
  if (!val) return fallback;
  const withSlash = val.startsWith("/") ? val : `/${val}`;
  return withSlash.length > 1 && withSlash.endsWith("/") ? withSlash.slice(0, -1) : withSlash;
}

export const PORTAL_PATHS = {
  superRoot: normalizePath(process.env.NEXT_PUBLIC_SUPERROOT_PATH, "/sr-9f3k7w2m8x4q6p"),
  superRootLogin: normalizePath(process.env.NEXT_PUBLIC_SUPERROOT_LOGIN_PATH, "/sr-9f3k7w2m8x4q6p-gate"),
  superRootForgot: normalizePath(process.env.NEXT_PUBLIC_SUPERROOT_FORGOT_PATH, "/sr-9f3k7w2m8x4q6p-recover"),
  adminLogin: normalizePath(process.env.NEXT_PUBLIC_ADMIN_LOGIN_PATH, "/ad-6v8n2c5r9j3t7h-gate"),
  adminForgot: normalizePath(process.env.NEXT_PUBLIC_ADMIN_FORGOT_PATH, "/ad-6v8n2c5r9j3t7h-recover"),
  memberLogin: normalizePath(process.env.NEXT_PUBLIC_MEMBER_LOGIN_PATH, "/mb-4z7p9k2w6m8d3x-signin"),
  memberRegister: normalizePath(process.env.NEXT_PUBLIC_MEMBER_REGISTER_PATH, "/mb-4z7p9k2w6m8d3x-signup"),
  memberForgot: normalizePath(process.env.NEXT_PUBLIC_MEMBER_FORGOT_PATH, "/mb-4z7p9k2w6m8d3x-recover"),
} as const;

export const LEGACY_BLOCKED_PATHS = [
  "/adminlogin",
  "/admin-forgot-password",
  "/superrootadminlogin",
  "/superrootadmin-forgot-password",
  "/superrootadmin",
  "/login",
  "/register",
  "/forgot-password",
] as const;

export function isLegacyBlockedPath(pathname: string): boolean {
  return LEGACY_BLOCKED_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
