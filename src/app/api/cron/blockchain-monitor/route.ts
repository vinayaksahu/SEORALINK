import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { runBlockchainMonitor } from "@/lib/blockchain/monitor";
import { serializeBlockchainData } from "@/lib/blockchain/config";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // 60s timeout for serverless runner

function safeSecretEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function handleMonitor(req: Request) {
  try {
    const authHeader = req.headers.get("authorization");
    const url = new URL(req.url);
    const querySecret = url.searchParams.get("secret");

    const expectedSecret = process.env.CRON_SECRET?.trim();
    const providedSecret = authHeader?.replace(/^Bearer\s+/i, "").trim() || querySecret?.trim();

    let authorized = Boolean(
      expectedSecret && providedSecret && safeSecretEqual(providedSecret, expectedSecret)
    );

    if (!authorized) {
      // Allow logged-in Admin or SuperRootAdmin to manually trigger reconciliation
      const session = await getSession();
      if (
        session &&
        (session.role === "SUPER_ROOT_ADMIN" || session.role === "SUPER_ADMIN" || session.role === "ADMIN")
      ) {
        authorized = true;
      }
    }

    if (!authorized) {
      return NextResponse.json({ error: "Unauthorized cron or reconciliation trigger" }, { status: 401 });
    }

    const blocksParam = url.searchParams.get("blocks");
    const maxBlocks = blocksParam ? parseInt(blocksParam, 10) : 80;

    const result = await runBlockchainMonitor(isNaN(maxBlocks) ? 80 : maxBlocks);

    return NextResponse.json({
      success: result.success,
      timestamp: new Date().toISOString(),
      result: serializeBlockchainData(result),
    });
  } catch (error: any) {
    console.error("[Cron Blockchain Monitor Error]", error);
    return NextResponse.json(
      { error: error.message || "Failed to execute blockchain monitor cycle" },
      { status: 500 }
    );
  }
}

export async function GET(req: Request) {
  return handleMonitor(req);
}

export async function POST(req: Request) {
  return handleMonitor(req);
}
