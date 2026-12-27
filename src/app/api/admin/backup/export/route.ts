import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import * as XLSX from "xlsx";

export async function GET(req: Request) {
  try {
    const session = await getSession();
    if (!session || (session.role !== "ADMIN" && session.role !== "SUPER_ADMIN")) {
      return NextResponse.json({ error: "Unauthorized administrative access" }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const format = (searchParams.get("format") || "json").toLowerCase();

    const branchUserFilter = {
      NOT: [
        { role: "SUPER_ROOT_ADMIN" as const },
        { customId: "SUPERROOT" },
      ],
      OR: [
        { adminId: session.userId },
        { id: session.userId },
      ],
    };

    const allowedConfigSuffixes = [`_${session.userId}`, `_${session.customId}`];
    const sensitiveKeyRegex = /(MNEMONIC|SECRET|PASSWORD|PASS|TOKEN|PRIVATE|API_?KEY|SESSION_REVOKED|SECURITY_|DEPOSIT_KILL_SWITCH|USDT_BSC_CONTRACT|BSC_RPC_URL)/i;

    // Fetch all database records strictly isolated to this admin's branch
    const [
      allSystemConfigs,
      users,
      queueEntries,
      ledgerEntries,
      depositRequests,
      withdrawalRequests,
      supportTickets,
    ] = await Promise.all([
      db.systemConfig.findMany({ orderBy: { key: "asc" } }),
      db.user.findMany({
        where: branchUserFilter,
        orderBy: { createdAt: "asc" },
      }),
      db.queueEntry.findMany({
        where: {
          OR: [
            { adminId: session.userId },
            { user: branchUserFilter },
          ],
        },
        orderBy: [{ tier: "asc" }, { queueIndex: "asc" }],
      }),
      db.ledgerEntry.findMany({
        where: { user: branchUserFilter },
        orderBy: { createdAt: "asc" },
      }),
      db.depositRequest.findMany({
        where: { user: branchUserFilter },
        orderBy: { createdAt: "asc" },
      }),
      db.withdrawalRequest.findMany({
        where: { user: branchUserFilter },
        orderBy: { createdAt: "asc" },
      }),
      db.supportTicket.findMany({
        where: { user: branchUserFilter },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    // Strictly restrict exported configs to non-sensitive keys belonging to THIS admin branch
    // (Prevents leaking DEPOSIT_MASTER_MNEMONIC, global configs, or other branches' configs)
    const systemConfigs = allSystemConfigs.filter(
      (c) =>
        !sensitiveKeyRegex.test(c.key) &&
        allowedConfigSuffixes.some((suffix) => c.key.endsWith(suffix))
    );

    // Format for serialization (strip passwordHash & transactionPin; convert Decimals/Dates)
    const formattedUsers = users.map(({ passwordHash: _ph, transactionPin: _tp, ...u }) => ({
      ...u,
      fundBalance: u.fundBalance.toString(),
      incomeBalance: u.incomeBalance.toString(),
      totalEarned: u.totalEarned.toString(),
      totalWithdrawn: u.totalWithdrawn.toString(),
      createdAt: u.createdAt.toISOString(),
      updatedAt: u.updatedAt.toISOString(),
    }));

    const formattedQueueEntries = queueEntries.map((q) => ({
      ...q,
      matchedAt: q.matchedAt ? q.matchedAt.toISOString() : null,
      upgradedAt: q.upgradedAt ? q.upgradedAt.toISOString() : null,
      createdAt: q.createdAt.toISOString(),
    }));

    const sanitizeText = (str?: string | null): string => {
      if (!str) return "";
      return str
        .replace(/Super Root updated configuration for /gi, "System requirement: ")
        .replace(/Super Root Admin/gi, "System Administration")
        .replace(/Super Root/gi, "System")
        .replace(/SUPERROOT/gi, "SYSTEM");
    };

    const formattedLedgerEntries = ledgerEntries.map((l) => ({
      ...l,
      description: l.description ? sanitizeText(l.description) : null,
      amount: l.amount.toString(),
      balanceBefore: l.balanceBefore.toString(),
      balanceAfter: l.balanceAfter.toString(),
      createdAt: l.createdAt.toISOString(),
    }));

    const formattedDepositRequests = depositRequests.map((d) => ({
      ...d,
      adminNote: d.adminNote ? sanitizeText(d.adminNote) : null,
      amount: d.amount.toString(),
      approvedAt: d.approvedAt ? d.approvedAt.toISOString() : null,
      createdAt: d.createdAt.toISOString(),
    }));

    const formattedWithdrawalRequests = withdrawalRequests.map((w) => ({
      ...w,
      adminNote: w.adminNote ? sanitizeText(w.adminNote) : null,
      amount: w.amount.toString(),
      feePercent: w.feePercent.toString(),
      feeAmount: w.feeAmount.toString(),
      netAmount: w.netAmount.toString(),
      processedAt: w.processedAt ? w.processedAt.toISOString() : null,
      createdAt: w.createdAt.toISOString(),
    }));

    const formattedSupportTickets = supportTickets.map((t) => ({
      ...t,
      adminReply: t.adminReply ? sanitizeText(t.adminReply) : null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));

    const formattedSystemConfigs = systemConfigs.map((c) => ({
      ...c,
      description: c.description ? sanitizeText(c.description) : null,
      updatedAt: c.updatedAt.toISOString(),
    }));

    const dateSlug = new Date().toISOString().split("T")[0];

    // 1. JSON Export Format
    if (format === "json") {
      const payload = {
        metadata: {
          app: "SEORALINK",
          version: "1.0.0",
          exportDate: new Date().toISOString(),
          exportedBy: session.email,
          totalRecords:
            formattedUsers.length +
            formattedQueueEntries.length +
            formattedLedgerEntries.length +
            formattedDepositRequests.length +
            formattedWithdrawalRequests.length +
            formattedSupportTickets.length +
            formattedSystemConfigs.length,
          counts: {
            users: formattedUsers.length,
            queueEntries: formattedQueueEntries.length,
            ledgerEntries: formattedLedgerEntries.length,
            depositRequests: formattedDepositRequests.length,
            withdrawalRequests: formattedWithdrawalRequests.length,
            supportTickets: formattedSupportTickets.length,
            systemConfigs: formattedSystemConfigs.length,
          },
        },
        data: {
          systemConfigs: formattedSystemConfigs,
          users: formattedUsers,
          queueEntries: formattedQueueEntries,
          ledgerEntries: formattedLedgerEntries,
          depositRequests: formattedDepositRequests,
          withdrawalRequests: formattedWithdrawalRequests,
          supportTickets: formattedSupportTickets,
        },
      };

      return new Response(JSON.stringify(payload, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Disposition": `attachment; filename="seoralink-backup-${dateSlug}.json"`,
        },
      });
    }

    // 2. Excel (.xlsx) Export Format
    if (format === "excel" || format === "xlsx") {
      const workbook = XLSX.utils.book_new();

      // Summary sheet
      const summaryData = [
        { Parameter: "Platform", Value: "SEORALINK Enterprise" },
        { Parameter: "Backup Generated At", Value: new Date().toISOString() },
        { Parameter: "Exported By Admin", Value: session.email },
        { Parameter: "Total Users", Value: formattedUsers.length },
        { Parameter: "Total Queue Entries", Value: formattedQueueEntries.length },
        { Parameter: "Total Ledger Transactions", Value: formattedLedgerEntries.length },
        { Parameter: "Total Deposit Requests", Value: formattedDepositRequests.length },
        { Parameter: "Total Withdrawal Requests", Value: formattedWithdrawalRequests.length },
        { Parameter: "Total Support Tickets", Value: formattedSupportTickets.length },
        { Parameter: "Total System Configs", Value: formattedSystemConfigs.length },
      ];
      const summarySheet = XLSX.utils.json_to_sheet(summaryData);
      XLSX.utils.book_append_sheet(workbook, summarySheet, "Overview");

      // Users sheet
      if (formattedUsers.length > 0) {
        const usersSheet = XLSX.utils.json_to_sheet(formattedUsers);
        XLSX.utils.book_append_sheet(workbook, usersSheet, "Users");
      }

      // Queue Entries sheet
      if (formattedQueueEntries.length > 0) {
        const queueSheet = XLSX.utils.json_to_sheet(formattedQueueEntries);
        XLSX.utils.book_append_sheet(workbook, queueSheet, "QueueEntries");
      }

      // Ledger Entries sheet
      if (formattedLedgerEntries.length > 0) {
        const ledgerSheet = XLSX.utils.json_to_sheet(formattedLedgerEntries);
        XLSX.utils.book_append_sheet(workbook, ledgerSheet, "LedgerEntries");
      }

      // Deposit Requests sheet
      if (formattedDepositRequests.length > 0) {
        const depositSheet = XLSX.utils.json_to_sheet(formattedDepositRequests);
        XLSX.utils.book_append_sheet(workbook, depositSheet, "DepositRequests");
      }

      // Withdrawal Requests sheet
      if (formattedWithdrawalRequests.length > 0) {
        const withdrawSheet = XLSX.utils.json_to_sheet(formattedWithdrawalRequests);
        XLSX.utils.book_append_sheet(workbook, withdrawSheet, "WithdrawalRequests");
      }

      // Support Tickets sheet
      if (formattedSupportTickets.length > 0) {
        const ticketsSheet = XLSX.utils.json_to_sheet(formattedSupportTickets);
        XLSX.utils.book_append_sheet(workbook, ticketsSheet, "SupportTickets");
      }

      // System Configs sheet
      if (formattedSystemConfigs.length > 0) {
        const configsSheet = XLSX.utils.json_to_sheet(formattedSystemConfigs);
        XLSX.utils.book_append_sheet(workbook, configsSheet, "SystemConfigs");
      }

      const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

      return new Response(buffer, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="seoralink-backup-${dateSlug}.xlsx"`,
        },
      });
    }

    return NextResponse.json(
      { error: "Invalid format requested. Must be 'json' or 'excel'" },
      { status: 400 }
    );
  } catch (error: any) {
    console.error("[Backup Export Error]", error);
    return NextResponse.json(
      { error: error.message || "Failed to generate database backup" },
      { status: 500 }
    );
  }
}
