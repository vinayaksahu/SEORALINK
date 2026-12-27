import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { cookies, headers } from "next/headers";
import { createHash, randomUUID } from "node:crypto";

const DEFAULT_FALLBACK_SECRET = "seoralink-default-jwt-secret-key-2026-auth";
const rawSecret = process.env.JWT_SECRET?.trim();

if (process.env.NODE_ENV === "production" && (!rawSecret || rawSecret === DEFAULT_FALLBACK_SECRET || rawSecret.length < 32)) {
  console.error("CRITICAL: Missing or weak JWT_SECRET in production environment!");
  throw new Error(
    "FATAL SECURITY CONFIGURATION: JWT_SECRET (min 32 chars) must be explicitly configured in production environment variables."
  );
}

const secretKey = rawSecret || DEFAULT_FALLBACK_SECRET;
const encodedKey = new TextEncoder().encode(secretKey);

export interface SessionPayload {
  userId: string;
  customId: string;
  username?: string | null;
  role: "USER" | "ADMIN" | "SUPER_ADMIN" | "SUPER_ROOT_ADMIN";
  email: string;
  fullName: string;
  adminId?: string | null;
  pwv?: string; // SHA-256 prefix of passwordHash; invalidates JWTs immediately on password change
  jti?: string;
  iat?: number;
}

export function computePasswordVersion(passwordHash: string): string {
  return createHash("sha256").update(passwordHash).digest("hex").slice(0, 16);
}

export function parseCsvEnv(value?: string | null): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function getIpFromHeaders(h: Headers): string {
  const cfIp = h.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const realIp = h.get("x-real-ip");
  if (realIp) return realIp.trim();
  const forwardedFor = h.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) return firstIp;
  }
  return "";
}

export function isAdmin(role?: string | null): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN" || role === "SUPER_ROOT_ADMIN";
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function hashPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, 10);
}

export async function comparePin(pin: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pin, hash);
}

export async function createSessionToken(payload: SessionPayload): Promise<string> {
  const expiration =
    payload.role === "SUPER_ROOT_ADMIN"
      ? "4h"
      : payload.role === "ADMIN" || payload.role === "SUPER_ADMIN"
      ? "12h"
      : "7d";

  return new SignJWT({ ...payload, jti: payload.jti || randomUUID() })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiration)
    .sign(encodedKey);
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, encodedKey, {
      algorithms: ["HS256"],
    });
    return payload as unknown as SessionPayload;
  } catch {
    return null;
  }
}

/**
 * Validates a JWT token against live database state:
 * - User exists, role matches token
 * - Password version (pwv) matches current passwordHash (invalidates tokens on password change & rejects legacy tokens)
 * - Not blocked/suspended (with Single-Exit exception preserved strictly for USER accounts)
 * - Issued after SESSION_REVOKED_BEFORE_ALL and SESSION_REVOKED_BEFORE_${userId}
 * - Request IP not in env BLOCKED_IPS or DB SECURITY_BLOCKED_IPS
 * - For SUPER_ROOT_ADMIN: optional env SUPERROOT_ALLOWED_IPS / SUPERROOT_ALLOWED_COUNTRIES enforcement
 */
export async function validateSessionTokenAgainstDb(
  token: string,
  reqHeaders?: Headers | null
): Promise<(SessionPayload & { status: string }) | null> {
  const payload = await verifySessionToken(token);
  if (!payload || !payload.userId || !payload.pwv) return null;

  try {
    let hdrs: Headers | null = reqHeaders ?? null;
    if (!hdrs) {
      try {
        hdrs = await headers();
      } catch {
        hdrs = null;
      }
    }

    const requestIp = hdrs ? getIpFromHeaders(hdrs) : "";
    const requestCountry = hdrs
      ? (hdrs.get("cf-ipcountry") || hdrs.get("x-vercel-ip-country") || "").toUpperCase().trim()
      : "";

    // Env IP blocklist check
    const envBlockedIps = parseCsvEnv(process.env.BLOCKED_IPS);
    if (requestIp && envBlockedIps.includes(requestIp)) {
      return null;
    }

    // Optional strict IP / country allowlist for SUPER_ROOT_ADMIN
    if (payload.role === "SUPER_ROOT_ADMIN") {
      const allowedIps = parseCsvEnv(process.env.SUPERROOT_ALLOWED_IPS);
      if (allowedIps.length > 0 && (!requestIp || !allowedIps.includes(requestIp))) {
        return null;
      }
      const allowedCountries = parseCsvEnv(process.env.SUPERROOT_ALLOWED_COUNTRIES).map((c) => c.toUpperCase());
      if (allowedCountries.length > 0 && (!requestCountry || !allowedCountries.includes(requestCountry))) {
        return null;
      }
    }

    const { db } = await import("./db");
    const [user, securityConfigs] = await Promise.all([
      db.user.findUnique({
        where: { id: payload.userId },
        select: { status: true, role: true, passwordHash: true },
      }),
      db.systemConfig.findMany({
        where: {
          key: {
            in: [
              "SESSION_REVOKED_BEFORE_ALL",
              `SESSION_REVOKED_BEFORE_${payload.userId}`,
              "SECURITY_BLOCKED_IPS",
            ],
          },
        },
        select: { key: true, value: true },
      }),
    ]);

    if (!user) return null;

    // Role must match token (prevents stale privilege escalation / downgrade)
    if (user.role !== payload.role) return null;

    // Password version check: changing password instantly kills all prior sessions
    const currentPwv = computePasswordVersion(user.passwordHash);
    if (payload.pwv !== currentPwv) return null;

    // Security configs check (DB blocklist & revocation watermarks)
    const configMap = new Map(securityConfigs.map((c) => [c.key, c.value]));
    const dbBlockedIps = parseCsvEnv(configMap.get("SECURITY_BLOCKED_IPS"));
    if (requestIp && dbBlockedIps.includes(requestIp)) {
      return null;
    }

    const tokenIat = typeof payload.iat === "number" ? payload.iat : 0;
    const revokedAll = Number(configMap.get("SESSION_REVOKED_BEFORE_ALL") || 0);
    const revokedUser = Number(configMap.get(`SESSION_REVOKED_BEFORE_${payload.userId}`) || 0);
    if ((revokedAll > 0 && tokenIat <= revokedAll) || (revokedUser > 0 && tokenIat <= revokedUser)) {
      return null;
    }

    // Status check: always reject blocked/suspended admins; check Single-Exit strictly for USER
    if (user.status === "SUSPENDED") return null;
    if (user.status === "BLOCKED") {
      if (isAdmin(user.role)) return null;
      const hasRankExit = await db.withdrawalRequest.findFirst({
        where: {
          userId: payload.userId,
          OR: [
            { feePercent: 20 },
            { adminNote: { contains: "CASHOUT" } },
            { adminNote: { contains: "RANK_EXIT" } },
            { amount: 20480 },
          ],
          status: { not: "REJECTED" },
        },
        select: { id: true },
      });
      if (!hasRankExit) return null;
    }

    return {
      ...payload,
      role: user.role,
      status: user.status,
    };
  } catch (err) {
    console.error("[Auth Validation Error]:", err);
    return null;
  }
}

export async function getSession(): Promise<SessionPayload | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("sl_session")?.value;
    if (!token) return null;
    return await validateSessionTokenAgainstDb(token);
  } catch {
    return null;
  }
}

/**
 * Validates session against database to ensure user exists, has not been
 * blocked or suspended, password has not changed, and reflects current live role.
 */
export async function getValidatedSession(): Promise<(SessionPayload & { status: string }) | null> {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get("sl_session")?.value;
    if (!token) return null;
    return await validateSessionTokenAgainstDb(token);
  } catch {
    return null;
  }
}
