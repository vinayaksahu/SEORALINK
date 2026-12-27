import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { generateAndSendOtp, OtpPurpose, isOtpFeatureEnabled } from "@/lib/otp";
import { getClientIp, checkRateLimitAsync, rateLimitResponse } from "@/lib/rateLimit";
import { isUserSystemExited } from "@/lib/userStatus";
import { canUserSponsor } from "@/lib/referralPolicy";
import { validateUsernameFormat } from "@/lib/utils";
import { PORTAL_PATHS } from "@/lib/portalPaths";
import { recordActivity } from "@/lib/auditLogger";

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

    // IP Rate Limit: max 6 OTP dispatches per 2 minutes (120s)
    const ipLimit = await checkRateLimitAsync(`otp:ip:${clientIp}`, {
      maxRequests: 6,
      windowSeconds: 120,
    });
    if (!ipLimit.success) {
      return rateLimitResponse(
        ipLimit.resetInSeconds,
        `Too many verification codes requested from this network. Please wait ${ipLimit.resetInSeconds} seconds.`
      );
    }

    const body = await req.json();
    const { purpose, email, sponsorCode, username, identifier, portal } = body as {
      purpose: OtpPurpose;
      email?: string;
      sponsorCode?: string;
      fullName?: string;
      username?: string;
      identifier?: string;
      portal?: "admin" | "super_root" | "member";
    };
    const isAdminReset = purpose === "FORGOT_PASSWORD" && portal === "admin";
    const isSuperRootReset = purpose === "FORGOT_PASSWORD" && portal === "super_root";

    if (isAdminReset || isSuperRootReset) {
      const expectedPath = isSuperRootReset ? PORTAL_PATHS.superRootForgot : PORTAL_PATHS.adminForgot;
      if (!hasMatchingRefererPath(req, expectedPath)) {
        return NextResponse.json({ error: "Not Found" }, { status: 404 });
      }
      const rateKey = isSuperRootReset ? `otp:super_root_reset:${clientIp}` : `otp:admin_reset:${clientIp}`;
      const privResetLimit = await checkRateLimitAsync(rateKey, {
        maxRequests: 3,
        windowSeconds: 900,
      });
      if (!privResetLimit.success) {
        return rateLimitResponse(
          privResetLimit.resetInSeconds,
          `Too many recovery requests. Please wait ${Math.ceil(privResetLimit.resetInSeconds / 60)} minutes.`
        );
      }
    }

    if (!purpose) {
      return NextResponse.json({ error: "OTP purpose is required" }, { status: 400 });
    }

    const validPurposes: OtpPurpose[] = [
      "REGISTRATION",
      "FORGOT_PASSWORD",
      "WITHDRAWAL",
      "PROFILE_UPDATE",
    ];

    if (!validPurposes.includes(purpose)) {
      return NextResponse.json({ error: "Invalid OTP purpose" }, { status: 400 });
    }

    // Resolve branch adminId from session, sponsor code, identifier, or target email
    let resolvedAdminId: string | null = null;
    const session = await getSession();
    if (session) {
      if (session.role === "ADMIN" || session.role === "SUPER_ADMIN") {
        resolvedAdminId = session.userId;
      } else if (session.adminId) {
        resolvedAdminId = session.adminId;
      } else {
        const u = await db.user.findUnique({
          where: { id: session.userId },
          select: { adminId: true },
        });
        resolvedAdminId = u?.adminId || null;
      }
    } else if (sponsorCode) {
      const sp = await db.user.findFirst({
        where: {
          OR: [
            { customId: { equals: sponsorCode.trim(), mode: "insensitive" } },
            { referralCode: { equals: sponsorCode.trim(), mode: "insensitive" } },
            { username: { equals: sponsorCode.trim().toLowerCase(), mode: "insensitive" } },
          ],
        },
        select: { id: true, role: true, adminId: true },
      });
      if (sp) {
        resolvedAdminId = (sp.role === "ADMIN" || sp.role === "SUPER_ADMIN") ? sp.id : sp.adminId;
      }
    } else if (identifier) {
      const cleanId = identifier.trim();
      const u = await db.user.findFirst({
        where: {
          OR: [
            { customId: { equals: cleanId, mode: "insensitive" } },
            { username: { equals: cleanId.toLowerCase(), mode: "insensitive" } },
          ],
        },
        select: { id: true, role: true, adminId: true },
      });
      if (u) {
        resolvedAdminId = (u.role === "ADMIN" || u.role === "SUPER_ADMIN") ? u.id : u.adminId;
      }
    } else if (email) {
      const u = await db.user.findFirst({
        where: { email: email.toLowerCase().trim() },
        select: { id: true, role: true, adminId: true },
      });
      if (u) {
        resolvedAdminId = (u.role === "ADMIN" || u.role === "SUPER_ADMIN") ? u.id : u.adminId;
      }
    }

    // Check if feature is enabled for this branch (admin & super_root password reset ALWAYS require OTP)
    if (!isAdminReset && !isSuperRootReset) {
      const isEnabled = await isOtpFeatureEnabled(purpose, resolvedAdminId);
      if (!isEnabled) {
        return NextResponse.json({
          success: true,
          bypassed: true,
          message: "OTP verification is currently bypassed by system policy.",
        });
      }
    }

    let targetEmail = email ? email.toLowerCase().trim() : "";
    let recipientName = "Member";

    // For Authenticated Actions (WITHDRAWAL, PROFILE_UPDATE)
    if (purpose === "WITHDRAWAL" || purpose === "PROFILE_UPDATE") {
      const session = await getSession();
      if (!session) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      const user = await db.user.findUnique({
        where: { id: session.userId },
        select: { email: true, fullName: true },
      });

      if (!user || !user.email) {
        return NextResponse.json({ error: "User account email not found" }, { status: 404 });
      }

      targetEmail = user.email;
      recipientName = user.fullName;
    }

    // For Public Actions (REGISTRATION, FORGOT_PASSWORD)
    if (!targetEmail || !targetEmail.includes("@")) {
      return NextResponse.json(
        { error: "A valid email address is required to receive verification code" },
        { status: 400 }
      );
    }

    // Additional validations for FORGOT_PASSWORD
    if (purpose === "FORGOT_PASSWORD") {
      const cleanIdentifier = identifier ? identifier.trim() : "";
      if (!cleanIdentifier) {
        return NextResponse.json(
          { error: isAdminReset ? "Admin ID is required." : "Member ID or Username is required to identify which account password to reset." },
          { status: 400 }
        );
      }

      if (isSuperRootReset) {
        const srLower = cleanIdentifier.toLowerCase();
        const isValidSrAlias = srLower === "superroot" || srLower === "superrootadmin" || srLower === "superroot@seoralink.com";
        const srAccount = await db.user.findFirst({
          where: {
            email: { equals: targetEmail, mode: "insensitive" },
            role: "SUPER_ROOT_ADMIN",
            status: "ACTIVE",
            ...(isValidSrAlias ? {} : { customId: { equals: cleanIdentifier, mode: "insensitive" } }),
          },
          select: { id: true, fullName: true, customId: true, role: true },
        });

        if (!srAccount) {
          await recordActivity({
            req,
            customId: cleanIdentifier.slice(0, 64),
            role: "SUPER_ROOT_ADMIN",
            action: "SUPER_ROOT_RESET_OTP_UNMATCHED",
            category: "SECURITY",
            details: { email: targetEmail },
          });
          return NextResponse.json({
            success: true,
            message: "If the Super Root ID and email match an active account, a 6-digit recovery code has been sent.",
          });
        }

        const srOtpResult = await generateAndSendOtp({
          email: targetEmail,
          purpose: "FORGOT_PASSWORD",
          recipientName: `${srAccount.fullName} (${srAccount.customId})`,
          forceRequire: true,
        });

        await recordActivity({
          req,
          userId: srAccount.id,
          customId: srAccount.customId,
          fullName: srAccount.fullName,
          role: srAccount.role,
          action: "SUPER_ROOT_RESET_OTP_SENT",
          category: "SECURITY",
          details: { sent: srOtpResult.success },
        });

        return NextResponse.json({
          success: true,
          message: "If the Super Root ID and email match an active account, a 6-digit recovery code has been sent.",
        });
      }

      if (isAdminReset) {
        const adminAccount = await db.user.findFirst({
          where: {
            email: { equals: targetEmail, mode: "insensitive" },
            customId: { equals: cleanIdentifier, mode: "insensitive" },
            role: { in: ["ADMIN", "SUPER_ADMIN"] },
            status: "ACTIVE",
          },
          select: { id: true, fullName: true, customId: true, role: true },
        });

        // Return consistent success response even if not matched (prevents admin ID/email enumeration)
        if (!adminAccount) {
          await recordActivity({
            req,
            customId: cleanIdentifier.slice(0, 64),
            role: "ADMIN",
            action: "ADMIN_RESET_OTP_UNMATCHED",
            category: "SECURITY",
            details: { email: targetEmail },
          });
          return NextResponse.json({
            success: true,
            message: "If the Admin ID and email match an active administrator account, a 6-digit recovery code has been sent.",
          });
        }

        const adminOtpResult = await generateAndSendOtp({
          email: targetEmail,
          purpose: "FORGOT_PASSWORD",
          recipientName: `${adminAccount.fullName} (${adminAccount.customId})`,
          adminId: adminAccount.id,
          forceRequire: true,
        });

        await recordActivity({
          req,
          userId: adminAccount.id,
          customId: adminAccount.customId,
          fullName: adminAccount.fullName,
          role: adminAccount.role,
          adminId: adminAccount.id,
          action: "ADMIN_RESET_OTP_SENT",
          category: "SECURITY",
          details: { sent: adminOtpResult.success },
        });

        return NextResponse.json({
          success: true,
          message: "If the Admin ID and email match an active administrator account, a 6-digit recovery code has been sent.",
        });
      }

      // Member forgot password: strictly exclude ADMIN, SUPER_ADMIN, and SUPER_ROOT_ADMIN
      const user = await db.user.findFirst({
        where: {
          email: { equals: targetEmail, mode: "insensitive" },
          role: "USER",
          OR: [
            { customId: { equals: cleanIdentifier, mode: "insensitive" } },
            { username: { equals: cleanIdentifier.toLowerCase(), mode: "insensitive" } },
          ],
        },
        select: { fullName: true, customId: true },
      });

      if (!user) {
        return NextResponse.json(
          { error: "No account found matching both this Member ID/Username and email address." },
          { status: 404 }
        );
      }
      recipientName = `${user.fullName} (${user.customId})`;
    }

    // Additional validations for REGISTRATION
    if (purpose === "REGISTRATION") {
      if (username !== undefined) {
        const usernameCheck = validateUsernameFormat(username);
        if (!usernameCheck.valid) {
          return NextResponse.json(
            { error: usernameCheck.error || "Invalid username format." },
            { status: 400 }
          );
        }
        const existingUsername = await db.user.findFirst({
          where: {
            OR: [
              { username: { equals: usernameCheck.normalized, mode: "insensitive" } },
              { customId: { equals: usernameCheck.normalized, mode: "insensitive" } },
              { referralCode: { equals: usernameCheck.normalized, mode: "insensitive" } },
            ],
          },
          select: { id: true },
        });
        if (existingUsername) {
          return NextResponse.json(
            { error: `Username "${usernameCheck.normalized}" is already taken. Please choose another username.` },
            { status: 400 }
          );
        }
      }

      if (body.fullName) {
        recipientName = body.fullName;
      }

      // Strictly validate Sponsor Referral Code if provided
      const regSponsorCode = typeof sponsorCode === "string" ? sponsorCode.trim() : "";
      if (regSponsorCode) {
        const sponsor = await db.user.findFirst({
          where: {
            OR: [
              { customId: { equals: regSponsorCode, mode: "insensitive" } },
              { referralCode: { equals: regSponsorCode, mode: "insensitive" } },
              { username: { equals: regSponsorCode.toLowerCase(), mode: "insensitive" } },
            ],
            NOT: [
              { role: "SUPER_ROOT_ADMIN" },
              { customId: "SUPERROOT" },
            ],
          },
          select: {
            id: true,
            customId: true,
            fullName: true,
            role: true,
            status: true,
          },
        });

        if (!sponsor) {
          return NextResponse.json(
            { error: "Invalid sponsor referral code. Account not found." },
            { status: 400 }
          );
        }

        const isSponsorExited = await isUserSystemExited(sponsor.id);
        if (isSponsorExited) {
          return NextResponse.json(
            { error: "This sponsor account has permanently exited the network under the Single-Exit protocol and cannot sponsor new members." },
            { status: 400 }
          );
        }

        const sponsorPolicyCheck = await canUserSponsor(sponsor);
        if (!sponsorPolicyCheck.allowed) {
          return NextResponse.json(
            { error: sponsorPolicyCheck.reason || "Sponsor account is not activated. Inactive accounts cannot sponsor new members." },
            { status: 400 }
          );
        }
      }
    }

    // Email rate limit: max 3 OTP requests per 2 minutes
    const emailLimit = await checkRateLimitAsync(`otp:email:${targetEmail}`, {
      maxRequests: 3,
      windowSeconds: 120,
    });
    if (!emailLimit.success) {
      return rateLimitResponse(
        emailLimit.resetInSeconds,
        `Too many verification codes requested for this email. Please wait ${emailLimit.resetInSeconds} seconds before requesting a new code.`
      );
    }

    const result = await generateAndSendOtp({
      email: targetEmail,
      purpose,
      recipientName,
      adminId: resolvedAdminId,
    });

    if (!result.success) {
      return NextResponse.json({ error: result.message }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      message: result.message,
    });
  } catch (error: any) {
    console.error("[Send OTP Route Error]", error);
    return NextResponse.json(
      { error: error.message || "Failed to dispatch verification code" },
      { status: 500 }
    );
  }
}
