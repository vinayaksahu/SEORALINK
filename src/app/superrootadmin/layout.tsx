import React from "react";
import { getSession } from "@/lib/auth";
import { notFound } from "next/navigation";

export default async function SuperRootAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session || session.role !== "SUPER_ROOT_ADMIN") {
    notFound();
  }

  return <>{children}</>;
}
