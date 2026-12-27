'use client';

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ShieldAlert, Lock, User, Eye, EyeOff, ArrowRight, ShieldCheck, Terminal, KeyRound } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PORTAL_PATHS } from "@/lib/portalPaths";

export default function SuperRootAdminLoginPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [requiresOtp, setRequiresOtp] = useState(false);
  const [emailMasked, setEmailMasked] = useState("");
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [infoMsg, setInfoMsg] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (otpCooldown > 0) {
      const t = setTimeout(() => setOtpCooldown((p) => p - 1), 1000);
      return () => clearTimeout(t);
    }
  }, [otpCooldown]);

  const submitLogin = async (isResend = false) => {
    setLoading(true);
    setError("");
    if (isResend) setInfoMsg("");

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identifier,
          password,
          portal: "super_root",
          otpCode: requiresOtp && !isResend ? otpCode.trim() : undefined,
          resendOtp: isResend,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Super Root Administrator authentication failed.");
      }

      if (data.requiresOtp) {
        setRequiresOtp(true);
        setEmailMasked(data.emailMasked || "");
        setInfoMsg(data.message || "A 6-digit login OTP has been sent to your registered email.");
        setOtpCooldown(45);
        return;
      }

      router.push(data.redirectTo || PORTAL_PATHS.superRoot);
      router.refresh();
    } catch (err: any) {
      setError(err.message || "Failed to authenticate Super Root credentials.");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitLogin(false);
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-[#040711] text-slate-100 selection:bg-rose-500 selection:text-white font-sans">
      <div className="absolute -top-40 -left-40 w-96 h-96 bg-rose-600/15 rounded-full blur-[140px] pointer-events-none" />
      <div className="absolute -bottom-40 -right-40 w-96 h-96 bg-amber-500/15 rounded-full blur-[140px] pointer-events-none" />

      <div className="absolute top-6 left-6 right-6 flex items-center justify-between z-20">
        <Link
          href="/"
          className="text-xs font-bold text-slate-400 hover:text-white flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-800 bg-slate-900/60 backdrop-blur-md transition-colors"
        >
          &larr; Back to Portal
        </Link>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-bold text-rose-400 px-3 py-1 rounded-lg bg-rose-500/10 border border-rose-500/30 tracking-wider">
            <Terminal className="w-3.5 h-3.5" /> ROOT SECURITY LAYER (2FA)
          </span>
          <ThemeToggle variant="compact" size="sm" showLabels={false} />
        </div>
      </div>

      <div className="w-full max-w-md bg-slate-900/95 border border-rose-500/30 p-8 rounded-3xl relative z-10 shadow-2xl backdrop-blur-2xl mt-12 sm:mt-0">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-rose-500/20 via-slate-900 to-amber-500/20 border border-rose-500/40 p-1 mb-4 shadow-xl shadow-rose-500/10">
            <div className="w-full h-full rounded-xl bg-[#040711] flex items-center justify-center">
              <ShieldAlert className="w-8 h-8 text-rose-500" />
            </div>
          </div>
          <h1 className="text-2xl font-black tracking-tight text-white flex items-center justify-center gap-2">
            SEORALINK <span className="text-transparent bg-clip-text bg-gradient-to-r from-rose-500 to-amber-400">Super Root</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1.5 font-mono">
            {requiresOtp
              ? `Enter 6-digit OTP sent to ${emailMasked || "registered email"}`
              : "Master Super Root Administrative Terminal"}
          </p>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs font-semibold mb-4 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {infoMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-semibold mb-4 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{infoMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {!requiresOtp ? (
            <>
              <div>
                <label className="block text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider mb-2">
                  Super Root Identifier
                </label>
                <div className="relative">
                  <User className="w-5 h-5 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Root Identifier (e.g. SUPERROOT)"
                    className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-white text-sm outline-none transition font-mono"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider">
                    Root Master Password
                  </label>
                  <Link
                    href={PORTAL_PATHS.superRootForgot}
                    className="text-[11px] font-bold text-amber-400 hover:underline"
                  >
                    Forgot Password?
                  </Link>
                </div>
                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                    <Lock className="w-4 h-4" />
                  </span>
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter root master password"
                    className="w-full pl-10 pr-10 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-white text-sm outline-none transition font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-white"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="p-4 rounded-xl border border-amber-500/40 bg-slate-950 space-y-3">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-mono font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5" /> 6-Digit Login OTP
                </label>
                <button
                  type="button"
                  disabled={loading || otpCooldown > 0}
                  onClick={() => submitLogin(true)}
                  className="text-[11px] font-bold text-amber-400 hover:underline disabled:opacity-50 cursor-pointer"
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
                className="w-full px-4 py-3 rounded-xl bg-slate-900 border border-amber-500/40 text-white text-base font-mono font-bold tracking-[0.4em] text-center outline-none focus:border-amber-400"
              />
              <button
                type="button"
                onClick={() => {
                  setRequiresOtp(false);
                  setOtpCode("");
                  setInfoMsg("");
                }}
                className="text-[11px] text-slate-400 hover:text-white font-mono cursor-pointer"
              >
                &larr; Change credentials
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || (requiresOtp && otpCode.length !== 6)}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 mt-6 transition disabled:opacity-50 tracking-wide cursor-pointer"
          >
            {loading
              ? "Verifying..."
              : requiresOtp
              ? "Verify OTP & Enter Console"
              : "Send Login OTP"}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="mt-8 pt-6 border-t border-slate-800/80 text-center">
          <p className="text-[11px] text-slate-500 font-mono">
            CONFIDENTIAL &bull; 2FA OTP REQUIRED &bull; AUTHORIZED ONLY
          </p>
        </div>
      </div>
    </div>
  );
}
