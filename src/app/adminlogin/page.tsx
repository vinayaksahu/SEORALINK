'use client';

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PORTAL_PATHS } from "@/lib/portalPaths";
import { Lock, Mail, ShieldAlert, ArrowRight, AlertCircle, ShieldCheck, KeyRound } from "lucide-react";

export default function AdminLoginPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [requiresOtp, setRequiresOtp] = useState(false);
  const [emailMasked, setEmailMasked] = useState("");
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [infoMsg, setInfoMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (otpCooldown > 0) {
      const t = setTimeout(() => setOtpCooldown((p) => p - 1), 1000);
      return () => clearTimeout(t);
    }
  }, [otpCooldown]);

  const submitLogin = async (isResend = false) => {
    setError("");
    if (isResend) setInfoMsg("");
    setLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier,
          password,
          requireAdmin: true,
          otpCode: requiresOtp && !isResend ? otpCode.trim() : undefined,
          resendOtp: isResend,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Admin authentication failed");
      }

      if (data.requiresOtp) {
        setRequiresOtp(true);
        setEmailMasked(data.emailMasked || "");
        setInfoMsg(data.message || "A 6-digit login OTP has been sent to your registered admin email.");
        setOtpCooldown(45);
        return;
      }

      router.push(data.redirectTo || "/admin");
      router.refresh();
    } catch (err: any) {
      setError(err.message || "Invalid administrative credentials");
    } finally {
      setLoading(false);
    }
  };

  const handleAdminLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitLogin(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#040711] text-slate-900 dark:text-[#e2e8f0] flex items-center justify-center p-6 selection:bg-[#d4af37] selection:text-black relative">
      <div className="absolute top-4 right-4 sm:top-6 sm:right-6">
        <ThemeToggle variant="segmented" size="xs" />
      </div>

      <div className="w-full max-w-md space-y-8">
        <div className="text-center flex flex-col items-center space-y-2">
          <Link href="/">
            <Logo size={44} />
          </Link>
          <div className="flex items-center gap-1.5 text-xs font-bold text-red-500 dark:text-[#d4af37] uppercase tracking-widest pt-2">
            <ShieldAlert size={14} /> Master Administration (2FA)
          </div>
          <h2 className="text-2xl font-black text-slate-900 dark:text-white tracking-wide">
            Enterprise Control Portal
          </h2>
          {requiresOtp && (
            <p className="text-xs text-slate-500 dark:text-[#94a3b8]">
              Enter 6-digit OTP sent to {emailMasked || "your admin email"}
            </p>
          )}
        </div>

        <div className="card-seoralink p-8 space-y-6 bg-white dark:bg-[#0d1424]/95 border-red-500/30 shadow-2xl">
          {error && (
            <div className="p-3.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-500 dark:text-red-400 text-xs flex items-center gap-2">
              <AlertCircle size={16} className="flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {infoMsg && (
            <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-xs flex items-center gap-2">
              <ShieldCheck size={16} className="flex-shrink-0" />
              <span>{infoMsg}</span>
            </div>
          )}

          <form onSubmit={handleAdminLogin} className="space-y-4">
            {!requiresOtp ? (
              <>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-[#cbd5e1] uppercase tracking-wider">
                    Admin Email or User ID
                  </label>
                  <div className="relative">
                    <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-[#64748b]" />
                    <input
                      type="text"
                      required
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="SL000001"
                      className="w-full bg-slate-50 dark:bg-[#0b1120] border border-red-500/30 text-slate-900 dark:text-white rounded-lg pl-10 pr-4 py-2.5 text-xs font-medium focus:outline-none focus:border-[#d4af37]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700 dark:text-[#cbd5e1] uppercase tracking-wider">
                      Master Security Password
                    </label>
                    <Link
                      href={PORTAL_PATHS.adminForgot}
                      className="text-[11px] font-bold text-[#b8860b] dark:text-[#d4af37] hover:underline"
                    >
                      Forgot Password?
                    </Link>
                  </div>
                  <div className="relative">
                    <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-[#64748b]" />
                    <input
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full bg-slate-50 dark:bg-[#0b1120] border border-red-500/30 text-slate-900 dark:text-white rounded-lg pl-10 pr-4 py-2.5 text-xs font-medium focus:outline-none focus:border-[#d4af37]"
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="p-4 rounded-xl border border-[#38bdf8]/40 bg-[#071124] space-y-3">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-[#38bdf8] uppercase tracking-wider flex items-center gap-1.5">
                    <KeyRound size={14} /> 6-Digit Login OTP
                  </label>
                  <button
                    type="button"
                    disabled={loading || otpCooldown > 0}
                    onClick={() => submitLogin(true)}
                    className="text-[11px] font-bold text-[#38bdf8] hover:underline disabled:opacity-50 cursor-pointer"
                  >
                    {otpCooldown > 0 ? `Resend in ${otpCooldown}s` : "Resend OTP"}
                  </button>
                </div>
                <input
                  type="text"
                  maxLength={6}
                  required
                  autoFocus
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, ""))}
                  placeholder="Enter 6-digit code"
                  className="w-full bg-[#0b1120] border border-[#38bdf8]/40 text-white rounded-lg px-4 py-3 text-base font-mono font-bold tracking-[0.4em] text-center focus:outline-none focus:border-[#38bdf8]"
                />
                <button
                  type="button"
                  onClick={() => {
                    setRequiresOtp(false);
                    setOtpCode("");
                    setInfoMsg("");
                  }}
                  className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                >
                  &larr; Change credentials
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={loading || (requiresOtp && otpCode.length !== 6)}
              className="btn-primary w-full py-3 text-xs font-bold flex items-center justify-center gap-2 mt-2 disabled:opacity-50 cursor-pointer"
            >
              {loading
                ? "Verifying..."
                : requiresOtp
                ? "Verify OTP & Authorize Session"
                : "Send Login OTP"}
              {!loading && <ArrowRight size={14} />}
            </button>
          </form>

          <div className="text-center pt-2 border-t border-slate-200 dark:border-[#1e293b] text-xs text-slate-500 dark:text-[#64748b]">
            Restricted access. 2FA Email OTP required. All attempts are audited.
          </div>
        </div>
      </div>
    </div>
  );
}
