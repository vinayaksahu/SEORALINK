import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { recordActivity } from "@/lib/auditLogger";

/**
 * POST: Immediately revokes active JWT sessions globally or for a specific user/admin.
 * Body: { scope: "ALL" | "USER", userId?: string, customId?: string }
 */
export async function POST(req: Request) {
  try {
    const session = await getSession();
    if (!session || session.role !== "SUPER_ROOT_ADMIN") {
      return NextResponse.json(
        { error: "Unauthorized. Super Root Admin access required." },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const scope = body.scope === "ALL" ? "ALL" : "USER";
    const nowEpoch = Math.floor(Date.now() / 1000).toString();

    if (scope === "ALL") {
      await db.systemConfig.upsert({
        where: { key: "SESSION_REVOKED_BEFORE_ALL" },
        update: {
          value: nowEpoch,
          description: "All JWT sessions issued at or before this Unix timestamp are revoked",
        },
        create: {
          key: "SESSION_REVOKED_BEFORE_ALL",
          value: nowEpoch,
          description: "All JWT sessions issued at or before this Unix timestamp are revoked",
        },
      });

      await recordActivity({
        req,
        userId: session.userId,
        customId: session.customId,
        fullName: session.fullName,
        role: session.role,
        action: "SESSIONS_REVOKED_ALL",
        category: "SECURITY",
        details: { revokedBefore: nowEpoch },
      });

      return NextResponse.json({
        success: true,
        message: "All active sessions across all portals have been revoked. Users must sign in again.",
        revokedBefore: nowEpoch,
      });
    }

    const targetRef = (body.userId || body.customId || "").trim();
    if (!targetRef) {
      return NextResponse.json(
        { error: "userId or customId is required when scope is USER." },
        { status: 400 }
      );
    }

    const targetUser = await db.user.findFirst({
      where: {
        OR: [
          { id: targetRef },
          { customId: { equals: targetRef, mode: "insensitive" } },
        ],
      },
      select: { id: true, customId: true, fullName: true },
    });

    if (!targetUser) {
      return NextResponse.json({ error: "Target user not found." }, { status: 404 });
    }

    await db.systemConfig.upsert({
      where: { key: `SESSION_REVOKED_BEFORE_${targetUser.id}` },
      update: {
        value: nowEpoch,
        description: `Revoked sessions for ${targetUser.customId} issued at or before this Unix timestamp`,
      },
      create: {
        key: `SESSION_REVOKED_BEFORE_${targetUser.id}`,
        value: nowEpoch,
        description: `Revoked sessions for ${targetUser.customId} issued at or before this Unix timestamp`,
      },
    });

    await recordActivity({
      req,
      userId: session.userId,
      customId: session.customId,
      fullName: session.fullName,
      role: session.role,
      action: "USER_SESSIONS_REVOKED",
      category: "SECURITY",
      targetUserId: targetUser.id,
      targetCustomId: targetUser.customId,
      details: { revokedBefore: nowEpoch },
    });

    return NextResponse.json({
      success: true,
      message: `All active sessions for ${targetUser.customId} (${targetUser.fullName}) have been revoked.`,
      revokedBefore: nowEpoch,
    });
  } catch (error: any) {
    console.error("[Revoke Sessions Error]:", error);
    return NextResponse.json(
      { error: "Failed to revoke sessions." },
      { status: 500 }
    );
  }
}
