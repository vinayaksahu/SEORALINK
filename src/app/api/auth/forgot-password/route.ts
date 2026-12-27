import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, parseCsvEnv } from "@/lib/auth";
import { validateAndConsumeOtp } from "@/lib/otp";
import { getClientIp, checkRateLimitAsync, rateLimitResponse } from "@/lib/rateLimit";
import { recordActivity, parseDeviceAndGeo } from "@/lib/auditLogger";
import { sendNotificationEmail } from "@/lib/mail";
import { PORTAL_PATHS } from "@/lib/portalPaths";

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

export async function POST(req: Request) {
  try {
    const clientIp = getClientIp(req);
    const geo = parseDeviceAndGeo(req);

    // Block known attacker IPs
    const envBlocked = parseCsvEnv(process.env.BLOCKED_IPS);
    const dbBlockedCfg = await db.systemConfig
      .findUnique({ where: { key: "SECURITY_BLOCKED_IPS" }, select: { value: true } })
      .catch(() => null);
    if (envBlocked.includes(clientIp) || parseCsvEnv(dbBlockedCfg?.value).includes(clientIp)) {
      return NextResponse.json({ error: "Access denied from this network." }, { status: 403 });
    }

    const body = await req.json();
    const { identifier, email, otpCode, newPassword, portal } = body;
    const isAdminReset = portal === "admin";

    if (isAdminReset && !hasMatchingRefererPath(req, PORTAL_PATHS.adminForgot)) {
      return NextResponse.json({ error: "Not Found" }, { status: 404 });
    }

    // IP rate limit: stricter for admin resets
    const ipLimit = await checkRateLimitAsync(`forgot:${isAdminReset ? "admin:" : ""}ip:${clientIp}`, {
      maxRequests: isAdminReset ? 3 : 5,
      windowSeconds: isAdminReset ? 900 : 300,
    });
    if (!ipLimit.success) {
      return rateLimitResponse(
        ipLimit.resetInSeconds,
        `Too many password reset requests from this network. Please wait ${Math.ceil(ipLimit.resetInSeconds / 60)} minutes.`
      );
    }

    const cleanIdentifier = typeof identifier === "string" ? identifier.trim() : "";
    if (!cleanIdentifier) {
      return NextResponse.json(
        { error: isAdminReset ? "Admin ID is required." : "Member ID or Username is required to identify your account" },
        { status: 400 }
      );
    }

    const cleanEmail = typeof email === "string" ? email.toLowerCase().trim() : "";
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return NextResponse.json(
        { error: "A valid email address is required" },
        { status: 400 }
      );
    }

    // Account + Email rate limit (cross-IP for admin)
    const accLimitKey = isAdminReset
      ? `forgot:admin:acc:${cleanIdentifier.toLowerCase()}`
      : `forgot:acc:${cleanIdentifier.toLowerCase()}:${cleanEmail}`;
    const emailLimit = await checkRateLimitAsync(accLimitKey, {
      maxRequests: 3,
      windowSeconds: isAdminReset ? 900 : 300,
    });
    if (!emailLimit.success) {
      return rateLimitResponse(
        emailLimit.resetInSeconds,
        `Too many password reset requests for this account. Please wait ${Math.ceil(emailLimit.resetInSeconds / 60)} minutes.`
      );
    }

    const minLen = isAdminReset ? 10 : 8;
    if (!newPassword || typeof newPassword !== "string" || newPassword.length < minLen) {
      return NextResponse.json(
        { error: `New password must be at least ${minLen} characters long for account security` },
        { status: 400 }
      );
    }

    if (!/[a-zA-Z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      return NextResponse.json(
        { error: "New password must contain both letters and numbers for account security" },
        { status: 400 }
      );
    }

    // Role isolation:
    // - SUPER_ROOT_ADMIN can NEVER be reset via email forgot-password!
    // - Admin reset ONLY matches active ADMIN / SUPER_ADMIN accounts
    // - Member reset ONLY matches USER accounts
    const user = isAdminReset
      ? await db.user.findFirst({
          where: {
            email: { equals: cleanEmail, mode: "insensitive" },
            customId: { equals: cleanIdentifier, mode: "insensitive" },
            role: { in: ["ADMIN", "SUPER_ADMIN"] },
            status: "ACTIVE",
          },
          select: { id: true, customId: true, username: true, email: true, fullName: true, role: true, adminId: true },
        })
      : await db.user.findFirst({
          where: {
            email: { equals: cleanEmail, mode: "insensitive" },
            role: "USER",
            OR: [
              { customId: { equals: cleanIdentifier, mode: "insensitive" } },
              { username: { equals: cleanIdentifier.toLowerCase(), mode: "insensitive" } },
            ],
          },
          select: { id: true, customId: true, username: true, email: true, fullName: true, role: true, adminId: true },
        });

    if (!user) {
      if (isAdminReset) {
        await recordActivity({
          req,
          customId: cleanIdentifier.slice(0, 64),
          role: "ADMIN",
          action: "ADMIN_PASSWORD_RESET_FAILED",
          category: "SECURITY",
          details: { reason: "Account not matched", email: cleanEmail },
        });
        return NextResponse.json(
          { error: "Invalid verification code or administrator details." },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: "No account found matching both this Member ID/Username and email address" },
        { status: 404 }
      );
    }

    // Admin password reset ALWAYS requires Email OTP regardless of toggle settings
    const otpValidation = await validateAndConsumeOtp({
      email: cleanEmail,
      code: otpCode,
      purpose: "FORGOT_PASSWORD",
      adminId: isAdminReset ? user.id : user.adminId,
      forceRequire: isAdminReset,
    });

    if (!otpValidation.success) {
      if (isAdminReset) {
        await recordActivity({
          req,
          userId: user.id,
          customId: user.customId,
          fullName: user.fullName,
          role: user.role,
          adminId: user.id,
          action: "ADMIN_PASSWORD_RESET_FAILED",
          category: "SECURITY",
          details: { reason: "Invalid OTP" },
        });
      }
      return NextResponse.json(
        { error: isAdminReset ? "Invalid verification code or administrator details." : (otpValidation.error || "Invalid or expired password reset verification code.") },
        { status: 400 }
      );
    }

    // Update passwordHash (also immediately revokes all existing JWTs via pwv mismatch!)
    const passwordHash = await hashPassword(newPassword);
    await db.user.update({
      where: { id: user.id },
      data: { passwordHash },
    });

    if (isAdminReset) {
      await recordActivity({
        req,
        userId: user.id,
        customId: user.customId,
        fullName: user.fullName,
        role: user.role,
        adminId: user.id,
        action: "ADMIN_PASSWORD_RESET_SELF",
        category: "SECURITY",
        details: { sessionsInvalidated: true },
      });

      const alertTo = process.env.SECURITY_ALERT_EMAIL?.trim() || user.email;
      void sendNotificationEmail({
        to: alertTo,
        subject: `[SEORALINK SECURITY] Admin Password Reset for ${user.customId}`,
        title: "Administrator Password Changed",
        message:
          `Password for admin account <strong>${user.customId}</strong> was just reset via Email OTP.<br>` +
          `Time (UTC): ${new Date().toISOString()}<br>` +
          `IP: ${geo.ipAddress} (${geo.country})<br>` +
          `Device: ${geo.os} / ${geo.browser}<br><br>` +
          `All prior sessions have been invalidated. If this was not you, contact Super Root immediately.`,
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      message: isAdminReset
        ? `Password for Admin ${user.customId} has been reset successfully! All old sessions have been signed out.`
        : `Password for ${user.customId}${user.username ? ` (@${user.username})` : ""} has been reset successfully! You may now sign in with your new password.`,
    });
  } catch (error: any) {
    console.error("[Forgot Password Error]", error);
    return NextResponse.json(
      { error: "Failed to reset password" },
      { status: 500 }
    );
  }
}
