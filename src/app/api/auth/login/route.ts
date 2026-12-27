import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { comparePassword, computePasswordVersion, createSessionToken, parseCsvEnv } from "@/lib/auth";
import { cookies } from "next/headers";
import { getClientIp, checkRateLimitAsync, rateLimitResponse } from "@/lib/rateLimit";
import { recordLoginSession, recordActivity, parseDeviceAndGeo } from "@/lib/auditLogger";
import { sendNotificationEmail } from "@/lib/mail";
import { PORTAL_PATHS } from "@/lib/portalPaths";
import { generateAndSendOtp, validateAndConsumeOtp } from "@/lib/otp";

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  if (local.length <= 2) return `${local[0] || "*"}***@${domain}`;
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

function hasMatchingRefererPath(req: Request, expectedPath: string): boolean {
  const referer = req.headers.get("referer");
  if (!referer) return false;
  try {
    const refUrl = new URL(referer);
    const reqHost = req.headers.get("host");
    if (reqHost && refUrl.host !== reqHost) return false;
    return refUrl.pathname === expectedPath;
  } catch {
    return false;
  }
}

function notifySuperRootSecurityEvent(params: {
  event: "LOGIN_SUCCESS" | "LOGIN_FAILED" | "LOGIN_BLOCKED";
  ipAddress: string;
  country: string;
  city: string;
  browser: string;
  os: string;
  reason?: string;
}) {
  const alertTo = process.env.SECURITY_ALERT_EMAIL?.trim() || process.env.SMTP_USER?.trim();
  if (!alertTo) return;
  const timestamp = new Date().toISOString();
  const title =
    params.event === "LOGIN_SUCCESS"
      ? "SUPER ROOT Login Detected"
      : params.event === "LOGIN_BLOCKED"
      ? "Blocked SUPER ROOT Login Attempt"
      : "Failed SUPER ROOT Login Attempt";
  const message =
    `Event: ${params.event}<br>` +
    `Time (UTC): ${timestamp}<br>` +
    `IP Address: ${params.ipAddress}<br>` +
    `Location: ${params.country}${params.city ? ` (${params.city})` : ""}<br>` +
    `Device: ${params.os} / ${params.browser}` +
    (params.reason ? `<br>Reason: ${params.reason}` : "") +
    `<br><br>If this was NOT you, immediately rotate SUPERROOT password, JWT_SECRET, and block this IP in Cloudflare WAF.`;

  // Fire-and-forget so login latency/outcome is unaffected
  void sendNotificationEmail({
    to: alertTo,
    subject: `[SEORALINK SECURITY] ${title} from ${params.ipAddress}`,
    title,
    message,
  }).catch((err) => {
    console.warn("[Security Alert Email Error]", err?.message || err);
  });
}

export async function POST(req: Request) {
  try {
    const clientIp = getClientIp(req);
    const geo = parseDeviceAndGeo(req);

    // Enforce env + DB IP blocklists before any login processing
    const envBlockedIps = parseCsvEnv(process.env.BLOCKED_IPS);
    const dbBlockedConfig = await db.systemConfig
      .findUnique({ where: { key: "SECURITY_BLOCKED_IPS" }, select: { value: true } })
      .catch(() => null);
    const dbBlockedIps = parseCsvEnv(dbBlockedConfig?.value);

    if (envBlockedIps.includes(clientIp) || dbBlockedIps.includes(clientIp)) {
      await recordLoginSession({
        req,
        customId: "BLOCKED_IP",
        role: "UNKNOWN",
        status: "FAILED",
        failureReason: "Blocked IP",
        portal: "member",
      });
      return NextResponse.json({ error: "Access denied from this network." }, { status: 403 });
    }

    // Global IP rate limit: max 10 login attempts per 60 seconds
    const ipLimit = await checkRateLimitAsync(`login:ip:${clientIp}`, {
      maxRequests: 10,
      windowSeconds: 60,
    });
    if (!ipLimit.success) {
      return rateLimitResponse(
        ipLimit.resetInSeconds,
        `Too many login attempts from this network. Please wait ${ipLimit.resetInSeconds} seconds before trying again.`
      );
    }

    const { identifier, password, requireAdmin, portal, otpCode, resendOtp } = await req.json();

    if (!identifier || !password || typeof identifier !== "string" || typeof password !== "string") {
      return NextResponse.json(
        { error: "Member ID or Username and password are required" },
        { status: 400 }
      );
    }

    const trimmed = identifier.trim();

    // Optional strict IP / country allowlist for Super Root portal logins
    if (portal === "super_root") {
      // Block direct API brute-forcing that bypassed the secret Super Root login URL
      if (!hasMatchingRefererPath(req, PORTAL_PATHS.superRootLogin)) {
        return NextResponse.json({ error: "Not Found" }, { status: 404 });
      }
      const allowedIps = parseCsvEnv(process.env.SUPERROOT_ALLOWED_IPS);
      if (allowedIps.length > 0 && !allowedIps.includes(clientIp)) {
        await recordLoginSession({
          req,
          customId: trimmed.slice(0, 64),
          role: "SUPER_ROOT_ADMIN",
          status: "FAILED",
          failureReason: "IP not in SUPERROOT_ALLOWED_IPS",
          portal: "super_root",
        });
        notifySuperRootSecurityEvent({
          event: "LOGIN_BLOCKED",
          ipAddress: geo.ipAddress,
          country: geo.country,
          city: geo.city,
          browser: geo.browser,
          os: geo.os,
          reason: "IP not in SUPERROOT_ALLOWED_IPS",
        });
        return NextResponse.json({ error: "Access denied from this network." }, { status: 403 });
      }
      const allowedCountries = parseCsvEnv(process.env.SUPERROOT_ALLOWED_COUNTRIES).map((c) => c.toUpperCase());
      if (allowedCountries.length > 0 && !allowedCountries.includes(geo.country.toUpperCase())) {
        await recordLoginSession({
          req,
          customId: trimmed.slice(0, 64),
          role: "SUPER_ROOT_ADMIN",
          status: "FAILED",
          failureReason: `Country ${geo.country} not in SUPERROOT_ALLOWED_COUNTRIES`,
          portal: "super_root",
        });
        notifySuperRootSecurityEvent({
          event: "LOGIN_BLOCKED",
          ipAddress: geo.ipAddress,
          country: geo.country,
          city: geo.city,
          browser: geo.browser,
          os: geo.os,
          reason: `Country ${geo.country} blocked`,
        });
        return NextResponse.json({ error: "Access denied from this region." }, { status: 403 });
      }
      // Cross-IP brute-force protection for Super Root portal: max 5 attempts per 15 min across all IPs
      const srGlobalLimit = await checkRateLimitAsync("login:super_root:global", {
        maxRequests: 5,
        windowSeconds: 900,
      });
      if (!srGlobalLimit.success) {
        return rateLimitResponse(
          srGlobalLimit.resetInSeconds,
          `Too many Super Root login attempts. Please wait ${Math.ceil(srGlobalLimit.resetInSeconds / 60)} minutes.`
        );
      }
    }

    // Disallow email login on member portal since multiple accounts can share the same email
    const isMemberPortal = portal !== "super_root" && portal !== "admin" && !requireAdmin;
    if ((portal === "admin" || requireAdmin) && !hasMatchingRefererPath(req, PORTAL_PATHS.adminLogin)) {
      return NextResponse.json({ error: "Not Found" }, { status: 404 });
    }
    if (isMemberPortal && trimmed.includes("@")) {
      return NextResponse.json(
        {
          error:
            "Email login is disabled because multiple accounts can share the same email. Please sign in with your unique Member ID (e.g. SL595592) or Username (e.g. soyun123).",
        },
        { status: 400 }
      );
    }

    // Account + IP rate limit: max 5 attempts per 60 seconds
    const accountLimit = await checkRateLimitAsync(`login:acc:${trimmed.toLowerCase()}:${clientIp}`, {
      maxRequests: 5,
      windowSeconds: 60,
    });
    if (!accountLimit.success) {
      return rateLimitResponse(
        accountLimit.resetInSeconds,
        `Too many login attempts for this account. Please wait ${accountLimit.resetInSeconds} seconds before trying again.`
      );
    }

    // Find user strictly by unique customId or username (with alias support for admin / superrootadmin)
    const orConditions: any[] = [
      { customId: { equals: trimmed, mode: "insensitive" } },
      { username: { equals: trimmed.toLowerCase(), mode: "insensitive" } },
      { referralCode: { equals: trimmed, mode: "insensitive" } },
    ];

    if (portal === "admin" || requireAdmin) {
      orConditions.push({
        email: { equals: trimmed.toLowerCase(), mode: "insensitive" },
        role: { in: ["ADMIN", "SUPER_ADMIN"] },
      });
    }

    if (portal === "super_root") {
      if (
        trimmed.toLowerCase() === "superrootadmin" ||
        trimmed.toLowerCase() === "superroot" ||
        trimmed.toLowerCase() === "superroot@seoralink.com"
      ) {
        orConditions.push({ customId: "SUPERROOT" });
        orConditions.push({ email: "superroot@seoralink.com" });
        orConditions.push({ role: "SUPER_ROOT_ADMIN" });
      }
    }

    const user = await db.user.findFirst({
      where: {
        OR: orConditions,
      },
    });

    if (!user) {
      await recordLoginSession({
        req,
        customId: trimmed.slice(0, 64),
        role: portal === "super_root" ? "SUPER_ROOT_ADMIN" : (portal === "admin" || requireAdmin) ? "ADMIN" : "USER",
        status: "FAILED",
        failureReason: "Unknown identifier",
        portal: portal === "super_root" ? "super_root" : (portal === "admin" || requireAdmin) ? "admin" : "member",
      });

      return NextResponse.json(
        {
          error:
            portal === "super_root"
              ? "Invalid Super Root Identifier or password"
              : (portal === "admin" || requireAdmin)
              ? "Invalid Admin ID or password"
              : "Invalid Member ID / Username or password",
        },
        { status: 401 }
      );
    }

    const isSuperRoot = user.role === "SUPER_ROOT_ADMIN";
    const isAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";

    // Cross-IP account lockout for privileged accounts
    if (isSuperRoot || isAdmin) {
      const privLimit = await checkRateLimitAsync(`login:priv:${user.id}`, {
        maxRequests: isSuperRoot ? 5 : 8,
        windowSeconds: 900,
      });
      if (!privLimit.success) {
        if (isSuperRoot) {
          notifySuperRootSecurityEvent({
            event: "LOGIN_BLOCKED",
            ipAddress: geo.ipAddress,
            country: geo.country,
            city: geo.city,
            browser: geo.browser,
            os: geo.os,
            reason: "Rate limit lockout triggered",
          });
        }
        return rateLimitResponse(
          privLimit.resetInSeconds,
          `Too many login attempts for this privileged account. Please wait ${Math.ceil(privLimit.resetInSeconds / 60)} minutes.`
        );
      }
    }

    if (user.status === "BLOCKED") {
      // If an Admin branch is blocked by Super Root Admin, show a technical gateway error
      // so zero-knowledge isolation is preserved (admin thinks it is a server/network timeout)
      if (isAdmin || portal === "admin") {
        return NextResponse.json(
          { error: "Error Code: ERR_CONNECTION_TIMED_OUT (504 Gateway Security Handshake Failed: 0x8004100E). Master cluster unreachable. Please try again later." },
          { status: 504 }
        );
      }

      const hasRankExit = await db.withdrawalRequest.findFirst({
        where: {
          userId: user.id,
          OR: [
            { feePercent: 20 },
            { adminNote: { contains: "CASHOUT" } },
            { adminNote: { contains: "RANK_EXIT" } },
            { amount: 20480 },
          ],
          status: { not: "REJECTED" },
        },
      });

      if (!hasRankExit) {
        return NextResponse.json(
          { error: "This account has been blocked by administration. Please contact support." },
          { status: 403 }
        );
      }
      // Accounts retired under Single-Exit protocol are permitted to log in and manage remaining commission balance
    }

    if (user.status === "SUSPENDED") {
      if (isAdmin || portal === "admin") {
        return NextResponse.json(
          { error: "Service Error: 503 Service Unavailable (ERR_NODE_MAINTENANCE_LOCKED). Master node currently in maintenance. Please try again later." },
          { status: 503 }
        );
      }
      return NextResponse.json(
        { error: "Account is suspended. Please contact administration." },
        { status: 403 }
      );
    }

    // Strict portal separation
    if (portal === "super_root") {
      if (!isSuperRoot) {
        return NextResponse.json(
          { error: "Access Denied. Invalid Super Root Administrator credentials." },
          { status: 403 }
        );
      }
    } else if (portal === "admin" || requireAdmin) {
      if (isSuperRoot) {
        return NextResponse.json(
          { error: "Invalid Admin ID or password" },
          { status: 401 }
        );
      }
      if (!isAdmin) {
        return NextResponse.json(
          { error: "Administrative privileges required" },
          { status: 403 }
        );
      }
    } else {
      // Default member portal - do not reveal administrator status for security
      if (isSuperRoot || isAdmin) {
        return NextResponse.json(
          { error: "Invalid Member ID or password" },
          { status: 401 }
        );
      }
    }

    const passwordMatch = await comparePassword(password, user.passwordHash);
    if (!passwordMatch) {
      await recordLoginSession({
        req,
        userId: user.id,
        customId: user.customId,
        fullName: user.fullName,
        role: user.role,
        adminId: user.adminId,
        status: "FAILED",
        failureReason: "Invalid password",
        portal: portal || (isSuperRoot ? "super_root" : isAdmin ? "admin" : "member"),
      });

      if (isSuperRoot) {
        notifySuperRootSecurityEvent({
          event: "LOGIN_FAILED",
          ipAddress: geo.ipAddress,
          country: geo.country,
          city: geo.city,
          browser: geo.browser,
          os: geo.os,
          reason: "Invalid password",
        });
      }

      return NextResponse.json(
        {
          error:
            portal === "super_root"
              ? "Invalid Super Root Identifier or password"
              : (portal === "admin" || requireAdmin)
              ? "Invalid Admin ID or password"
              : "Invalid Member ID or password",
        },
        { status: 401 }
      );
    }

    // Mandatory Email OTP (2FA) for SUPER_ROOT_ADMIN, ADMIN, and SUPER_ADMIN logins
    // Password has ALREADY been verified above before sending or checking OTP.
    if (isSuperRoot || isAdmin) {
      const otpPurpose = isSuperRoot ? "SUPER_ROOT_LOGIN" : "ADMIN_LOGIN";
      const cleanOtp = typeof otpCode === "string" ? otpCode.trim() : "";

      if (!cleanOtp || resendOtp) {
        const otpRes = await generateAndSendOtp({
          email: user.email,
          purpose: otpPurpose,
          recipientName: `${user.fullName} (${user.customId})`,
          adminId: isAdmin ? user.id : null,
          forceRequire: true,
        });

        await recordActivity({
          req,
          userId: user.id,
          customId: user.customId,
          fullName: user.fullName,
          role: user.role,
          adminId: isAdmin ? user.id : null,
          action: isSuperRoot ? "SUPER_ROOT_LOGIN_OTP_SENT" : "ADMIN_LOGIN_OTP_SENT",
          category: "SECURITY",
          details: { sent: otpRes.success, resend: Boolean(resendOtp) },
        });

        if (!otpRes.success) {
          return NextResponse.json(
            { error: otpRes.message || "Failed to send login OTP email. Check SMTP configuration." },
            { status: otpRes.cooldownSeconds ? 429 : 500 }
          );
        }

        return NextResponse.json({
          success: true,
          requiresOtp: true,
          emailMasked: maskEmail(user.email),
          message: `A 6-digit login OTP has been sent to ${maskEmail(user.email)}.`,
        });
      }

      const otpValidation = await validateAndConsumeOtp({
        email: user.email,
        code: cleanOtp,
        purpose: otpPurpose,
        adminId: isAdmin ? user.id : null,
        forceRequire: true,
      });

      if (!otpValidation.success) {
        await recordLoginSession({
          req,
          userId: user.id,
          customId: user.customId,
          fullName: user.fullName,
          role: user.role,
          adminId: user.adminId,
          status: "FAILED",
          failureReason: "Invalid or expired login OTP",
          portal: isSuperRoot ? "super_root" : "admin",
        });

        if (isSuperRoot) {
          notifySuperRootSecurityEvent({
            event: "LOGIN_FAILED",
            ipAddress: geo.ipAddress,
            country: geo.country,
            city: geo.city,
            browser: geo.browser,
            os: geo.os,
            reason: "Invalid or expired 2FA login OTP",
          });
        }

        return NextResponse.json(
          { error: otpValidation.error || "Invalid or expired login OTP code." },
          { status: 401 }
        );
      }
    }

    // Record successful login session & activity
    await recordLoginSession({
      req,
      userId: user.id,
      customId: user.customId,
      fullName: user.fullName,
      role: user.role,
      adminId: user.adminId,
      status: "SUCCESS",
      portal: portal || (isSuperRoot ? "super_root" : isAdmin ? "admin" : "member"),
    });

    await recordActivity({
      req,
      userId: user.id,
      customId: user.customId,
      fullName: user.fullName,
      role: user.role,
      adminId: user.adminId,
      action: "LOGIN",
      category: "AUTH",
      details: {
        portal: portal || (isSuperRoot ? "super_root" : isAdmin ? "admin" : "member"),
        role: user.role,
      },
    });

    if (isSuperRoot) {
      notifySuperRootSecurityEvent({
        event: "LOGIN_SUCCESS",
        ipAddress: geo.ipAddress,
        country: geo.country,
        city: geo.city,
        browser: geo.browser,
        os: geo.os,
      });
    }

    // Determine redirect
    let redirectTo = "/member/dashboard";
    if (isSuperRoot) {
      redirectTo = PORTAL_PATHS.superRoot;
    } else if (isAdmin) {
      redirectTo = "/admin";
    }

    // Create session token bound to current passwordHash version (pwv)
    const token = await createSessionToken({
      userId: user.id,
      customId: user.customId,
      username: user.username,
      role: user.role,
      email: user.email,
      fullName: user.fullName,
      adminId: user.adminId,
      pwv: computePasswordVersion(user.passwordHash),
    });

    // Set cookie (shorter maxAge for privileged accounts)
    const cookieMaxAge = isSuperRoot
      ? 60 * 60 * 4
      : isAdmin
      ? 60 * 60 * 12
      : 60 * 60 * 24 * 7;

    const cookieStore = await cookies();
    cookieStore.set("sl_session", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: cookieMaxAge,
      path: "/",
    });

    return NextResponse.json({
      success: true,
      redirectTo,
      user: {
        id: user.id,
        customId: user.customId,
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        status: user.status,
      },
    });
  } catch (error: any) {
    console.error("[Login Error]", error);
    return NextResponse.json(
      { error: "Failed to process login" },
      { status: 500 }
    );
  }
}
