'use client';

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ShieldAlert,
  Lock,
  Mail,
  KeyRound,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Terminal,
  User,
} from "lucide-react";
import { ThemeToggle } from "@/components/ThemeToggle";
import { PORTAL_PATHS } from "@/lib/portalPaths";

export default function SuperRootAdminForgotPasswordPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("SUPERROOT");
  const [email, setEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [step, setStep] = useState<"REQUEST_CODE" | "ENTER_NEW_PASSWORD">("REQUEST_CODE");
  const [sendingOtp, setSendingOtp] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [otpCooldown, setOtpCooldown] = useState(0);

  useEffect(() => {
    if (otpCooldown > 0) {
      const timer = setTimeout(() => setOtpCooldown((prev) => prev - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [otpCooldown]);

  const handleSendCode = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError("");
    setSuccess("");

    if (!identifier.trim()) {
      setError("Please enter your Super Root Identifier.");
      return;
    }
    if (!email || !email.includes("@")) {
      setError("Please enter your registered Super Root email address.");
      return;
    }

    setSendingOtp(true);
    try {
      const res = await fetch("/api/auth/otp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purpose: "FORGOT_PASSWORD",
          portal: "super_root",
          identifier: identifier.trim(),
          email: email.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to dispatch recovery code.");

      setStep("ENTER_NEW_PASSWORD");
      setOtpCooldown(45);
      setSuccess(
        data.message ||
          "If the Super Root ID and email match an active account, a 6-digit recovery code has been sent."
      );
    } catch (err: any) {
      setError(err.message || "Failed to dispatch recovery code.");
    } finally {
      setSendingOtp(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccess("");

    if (!otpCode || otpCode.trim().length !== 6) {
      setError("Please enter the 6-digit verification code sent to your email.");
      return;
    }
    if (!newPassword || newPassword.length < 12) {
      setError("Super Root password must be at least 12 characters long.");
      return;
    }
    if (!/[a-zA-Z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setError("Password must contain both letters and numbers.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match. Please re-enter.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          portal: "super_root",
          identifier: identifier.trim(),
          email: email.trim(),
          otpCode: otpCode.trim(),
          newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to reset Super Root password.");

      setSuccess(data.message || "Super Root password updated. Redirecting...");
      setTimeout(() => {
        router.push(PORTAL_PATHS.superRootLogin);
      }, 2000);
    } catch (err: any) {
      setError(err.message || "Failed to reset Super Root password.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden bg-[#040711] text-slate-100 selection:bg-rose-500 selection:text-white font-sans">
      <div className="absolute -top-40 -left-40 w-96 h-96 bg-rose-600/15 rounded-full blur-[140px] pointer-events-none" />
      <div className="absolute -bottom-40 -right-40 w-96 h-96 bg-amber-500/15 rounded-full blur-[140px] pointer-events-none" />

      <div className="absolute top-6 left-6 right-6 flex items-center justify-between z-20">
        <Link
          href={PORTAL_PATHS.superRootLogin}
          className="text-xs font-bold text-slate-400 hover:text-white flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-800 bg-slate-900/60 backdrop-blur-md transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Root Login
        </Link>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-bold text-rose-400 px-3 py-1 rounded-lg bg-rose-500/10 border border-rose-500/30 tracking-wider">
            <Terminal className="w-3.5 h-3.5" /> ROOT RECOVERY
          </span>
          <ThemeToggle variant="compact" size="sm" showLabels={false} />
        </div>
      </div>

      <div className="w-full max-w-md bg-slate-900/95 border border-rose-500/30 p-8 rounded-3xl relative z-10 shadow-2xl backdrop-blur-2xl mt-12 sm:mt-0">
        <div className="text-center mb-6">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-rose-500/20 via-slate-900 to-amber-500/20 border border-rose-500/40 p-1 mb-4 shadow-xl shadow-rose-500/10">
            <div className="w-full h-full rounded-xl bg-[#040711] flex items-center justify-center">
              <ShieldAlert className="w-8 h-8 text-rose-500" />
            </div>
          </div>
          <h1 className="text-2xl font-black tracking-tight text-white">
            Super Root <span className="text-transparent bg-clip-text bg-gradient-to-r from-rose-500 to-amber-400">Recovery</span>
          </h1>
          <p className="text-xs text-slate-400 mt-1.5 font-mono">
            Mandatory 6-digit Email OTP verification
          </p>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs font-semibold mb-4 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-semibold mb-4 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>{success}</span>
          </div>
        )}

        {step === "REQUEST_CODE" ? (
          <form onSubmit={handleSendCode} className="space-y-4">
            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                Super Root Identifier
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="SUPERROOT"
                  className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-white text-sm outline-none transition font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                Registered Super Root Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Enter registered email"
                  className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-white text-sm outline-none transition font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={sendingOtp}
              className="w-full py-3.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 mt-4 transition disabled:opacity-50 tracking-wide cursor-pointer"
            >
              {sendingOtp ? "Sending OTP..." : "Send Recovery OTP"} <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <div className="p-3.5 rounded-xl border border-amber-500/40 bg-slate-950 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-mono font-bold text-amber-400 uppercase tracking-wider">
                  6-Digit OTP Code
                </label>
                <button
                  type="button"
                  disabled={sendingOtp || otpCooldown > 0}
                  onClick={() => handleSendCode()}
                  className="text-[11px] font-bold text-amber-400 hover:underline disabled:opacity-50 cursor-pointer"
                >
                  {sendingOtp ? "Sending..." : otpCooldown > 0 ? `Resend in ${otpCooldown}s` : "Resend Code"}
                </button>
              </div>
              <input
                type="text"
                maxLength={6}
                required
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, ""))}
                placeholder="Enter 6-digit code"
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-900 border border-amber-500/40 text-white text-sm font-mono font-bold tracking-widest outline-none focus:border-amber-400"
              />
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                New Root Password (min 12 chars)
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Min 12 characters (letters + numbers)"
                  className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-white text-sm outline-none transition font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider mb-1.5">
                Confirm New Password
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat new password"
                  className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-700 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-white text-sm outline-none transition font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-rose-600/25 mt-4 transition disabled:opacity-50 tracking-wide cursor-pointer"
            >
              {loading ? "Resetting Root Password..." : "Reset Root Password"} <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        )}

        <div className="mt-6 pt-5 border-t border-slate-800/80 text-center">
          <Link href={PORTAL_PATHS.superRootLogin} className="text-xs text-slate-400 hover:text-rose-400 font-mono">
            &larr; Return to Super Root Login
          </Link>
        </div>
      </div>
    </div>
  );
}
