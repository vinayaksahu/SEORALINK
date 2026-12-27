import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { hashPassword, computePasswordVersion, createSessionToken } from "@/lib/auth";
import { generateCustomId, validateUsernameFormat } from "@/lib/utils";
import { cookies } from "next/headers";
import { isUserSystemExited } from "@/lib/userStatus";
import { validateAndConsumeOtp } from "@/lib/otp";
import { getClientIp, checkRateLimitAsync, rateLimitResponse } from "@/lib/rateLimit";
import { canUserSponsor } from "@/lib/referralPolicy";

export async function POST(req: Request) {
  try {
    const clientIp = getClientIp(req);

    // Rate limit: max 5 registrations per 10 minutes per IP
    const registerLimit = await checkRateLimitAsync(`register:ip:${clientIp}`, {
      maxRequests: 5,
      windowSeconds: 600,
    });
    if (!registerLimit.success) {
      return rateLimitResponse(
        registerLimit.resetInSeconds,
        `Too many registration requests from this network. Please try again in ${Math.ceil(registerLimit.resetInSeconds / 60)} minutes.`
      );
    }

    const { fullName, username, email, phone, password, sponsorCode, otpCode } = await req.json();

    if (!fullName || !username || !email || !password) {
      return NextResponse.json(
        { error: "Full name, username, email, and password are required" },
        { status: 400 }
      );
    }

    if (typeof fullName !== "string" || /[<>]/.test(fullName) || /(onerror|onload|javascript:|<script)/i.test(fullName)) {
      return NextResponse.json(
        { error: "Full name cannot contain HTML tags or script content." },
        { status: 400 }
      );
    }

    // Validate unique username format & security rules
    const usernameCheck = validateUsernameFormat(username);
    if (!usernameCheck.valid) {
      return NextResponse.json(
        { error: usernameCheck.error || "Invalid username format" },
        { status: 400 }
      );
    }
    const cleanUsername = usernameCheck.normalized;

    if (typeof password !== "string" || password.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters long for account security" },
        { status: 400 }
      );
    }

    const hasLetter = /[a-zA-Z]/.test(password);
    const hasDigit = /[0-9]/.test(password);
    if (!hasLetter || !hasDigit) {
      return NextResponse.json(
        { error: "Password must contain both letters and numbers for account security" },
        { status: 400 }
      );
    }

    // Check if username is already taken (or collides with any customId / referralCode)
    const existingUsername = await db.user.findFirst({
      where: {
        OR: [
          { username: { equals: cleanUsername, mode: "insensitive" } },
          { customId: { equals: cleanUsername, mode: "insensitive" } },
          { referralCode: { equals: cleanUsername, mode: "insensitive" } },
        ],
      },
      select: { id: true },
    });
    if (existingUsername) {
      return NextResponse.json(
        { error: `Username "${cleanUsername}" is already taken. Please choose a different unique username.` },
        { status: 400 }
      );
    }

    // Verify OTP code if Registration OTP is enabled
    const otpValidation = await validateAndConsumeOtp({
      email: email.toLowerCase().trim(),
      code: otpCode,
      purpose: "REGISTRATION",
    });

    if (!otpValidation.success) {
      return NextResponse.json(
        { error: otpValidation.error || "Email verification OTP code is invalid or expired." },
        { status: 400 }
      );
    }

    // Resolve sponsor and assigned admin branch
    let sponsorId: string | null = null;
    let assignedAdminId: string | null = null;

    if (sponsorCode && sponsorCode.trim()) {
      const code = sponsorCode.trim();
      const sponsor = await db.user.findFirst({
        where: {
          OR: [
            { customId: { equals: code, mode: "insensitive" } },
            { referralCode: { equals: code, mode: "insensitive" } },
            { username: { equals: code.toLowerCase(), mode: "insensitive" } },
          ],
          NOT: [
            { role: "SUPER_ROOT_ADMIN" },
            { customId: "SUPERROOT" },
          ],
        },
      });

      if (sponsor) {
        // Prevent registering under Super Root Admin
        if (sponsor.role === "SUPER_ROOT_ADMIN") {
          return NextResponse.json(
            { error: "Invalid sponsor referral code. Please check and try again." },
            { status: 400 }
          );
        }

        // Check if sponsor has exited system under Single-Exit protocol
        const isSponsorExited = await isUserSystemExited(sponsor.id);
        if (isSponsorExited) {
          return NextResponse.json(
            { error: "This sponsor account has permanently exited the network under the Single-Exit protocol and can no longer sponsor or refer new members." },
            { status: 400 }
          );
        }

        // Check if system policy requires active sponsor to refer
        const sponsorPolicyCheck = await canUserSponsor(sponsor);
        if (!sponsorPolicyCheck.allowed) {
          return NextResponse.json(
            { error: sponsorPolicyCheck.reason },
            { status: 400 }
          );
        }

        sponsorId = sponsor.id;
        if (sponsor.role === "ADMIN" || sponsor.role === "SUPER_ADMIN") {
          assignedAdminId = sponsor.id;
        } else {
          assignedAdminId = sponsor.adminId || null;
        }
      } else {
        return NextResponse.json(
          { error: "Invalid sponsor referral code. Please check and try again." },
          { status: 400 }
        );
      }
    }

    // If no sponsor or unassigned, assign to default active Admin branch
    if (!assignedAdminId) {
      const defaultAdmin = await db.user.findFirst({
        where: {
          role: { in: ["ADMIN", "SUPER_ADMIN"] },
          NOT: { role: "SUPER_ROOT_ADMIN" },
          status: "ACTIVE",
        },
        orderBy: { createdAt: "asc" },
      });
      assignedAdminId = defaultAdmin?.id || null;
    }

    // Generate completely random unique customId (SL + 6 random digits)
    let customId = generateCustomId();
    while (await db.user.findUnique({ where: { customId } })) {
      customId = generateCustomId();
    }

    // Hash password
    const passwordHash = await hashPassword(password);

    // Create user
    const user = await db.user.create({
      data: {
        customId,
        username: cleanUsername,
        referralCode: customId,
        fullName: fullName.trim(),
        email: email.toLowerCase().trim(),
        phone: phone ? phone.trim() : null,
        passwordHash,
        sponsorId,
        adminId: assignedAdminId,
        status: "INACTIVE", // Account pending $10 activation
        currentTier: 0,
      },
    });

    // Create session token bound to password version
    const token = await createSessionToken({
      userId: user.id,
      customId: user.customId,
      username: user.username,
      role: user.role,
      email: user.email,
      fullName: user.fullName,
      adminId: user.adminId,
      pwv: computePasswordVersion(passwordHash),
    });

    // Set HTTP-only cookie
    const cookieStore = await cookies();
    cookieStore.set("sl_session", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 7, // 7 days
      path: "/",
    });

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        customId: user.customId,
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        status: user.status,
      },
    });
  } catch (error: any) {
    console.error("[Register Error]", error);
    return NextResponse.json(
      { error: error.message || "Failed to register account" },
      { status: 500 }
    );
  }
}
