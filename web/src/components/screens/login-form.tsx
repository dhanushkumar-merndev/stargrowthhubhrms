"use client";

import { useState, type FormEvent } from "react";
import { ApiError } from "@/lib/api";
import { employeeCodeError } from "@/lib/routing";
import { useSession } from "@/lib/session";
import { Glyph } from "../glyphs";
import { Banner, Button, TextField } from "../ui";
import { SignInFrame } from "./sign-in-frame";

export function LoginForm({ initialCode = "" }: { initialCode?: string }) {
  const { login, loginTwoStep, message } = useSession();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState(initialCode);
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const codeErr = touched ? employeeCodeError(code) : null;
  const pwErr = touched && !password ? "Enter your password" : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (employeeCodeError(code) || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await login(code.trim().toUpperCase(), password);
      if (next?.challenge) {
        setChallenge(next.challenge);
        setOtp("");
        setPassword("");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not sign in. Please try again.");
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    const clean = otp.replace(/[\s-]/g, "");
    if (busy || !challenge) return;
    if (recovery ? !/^[A-Za-z0-9]{8}$/.test(clean) : !/^\d{6}$/.test(clean)) {
      setError(recovery ? "Enter one of your recovery codes, like K7QM-2XRP." : "Enter the 6-digit code from your authenticator app.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await loginTwoStep(challenge, otp);
    } catch (err) {
      if (err instanceof ApiError && err.code === "CHALLENGE_EXPIRED") {
        setChallenge(null);
        setError(err.message);
      } else setError(err instanceof ApiError ? err.message : "Could not sign in. Please try again.");
      setOtp("");
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <SignInFrame title="Two-step sign-in" subtitle={recovery ? "Enter one of the recovery codes you saved. Each code works once." : "Open your authenticator app and enter the 6-digit code for HRMS."}>
        <form onSubmit={submitCode} noValidate className="flex flex-col">
          <div className="flex flex-col gap-4">
            <TextField
              label={recovery ? "Recovery code" : "6-digit code"}
              autoComplete="one-time-code"
              inputMode={recovery ? "text" : "numeric"}
              autoCapitalize={recovery ? "characters" : "off"}
              autoCorrect="off"
              spellCheck={false}
              maxLength={recovery ? 12 : 9}
              autoFocus
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
            />
            {error && <Banner>{error}</Banner>}
          </div>
          <Button type="submit" busy={busy} className="mt-6">
            Verify
          </Button>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button
              variant="text"
              onClick={() => {
                setRecovery(!recovery);
                setOtp("");
                setError(null);
              }}
            >
              {recovery ? "Use the app code instead" : "Use a recovery code"}
            </Button>
            <Button
              variant="text"
              onClick={() => {
                setChallenge(null);
                setRecovery(false);
                setError(null);
              }}
            >
              Start over
            </Button>
          </div>
          <p className="mt-2 text-center text-body-sm text-text-secondary">Lost your phone and codes? Ask your Admin to turn off two-step sign-in for you.</p>
        </form>
      </SignInFrame>
    );
  }

  return (
    <SignInFrame title="Welcome back" subtitle="Sign in to your HRMS workspace.">
      <form onSubmit={submit} noValidate className="flex flex-col">
        <div className="flex flex-col gap-4">
          {message && !error && <Banner tone="warning">{message}</Banner>}
          <TextField
            label="Employee ID"
            placeholder="e.g. EMP001"
            icon="badge"
            autoComplete="username"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={32}
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            error={codeErr}
          />
          <TextField
            label="Password"
            placeholder="Enter your password"
            icon="lock"
            revealable
            autoComplete="current-password"
            autoCorrect="off"
            spellCheck={false}
            maxLength={256}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={pwErr}
          />
          {error && <Banner>{error}</Banner>}
        </div>
        <Button type="submit" busy={busy} className="mt-6">
          Sign in
        </Button>
        <details className="group mt-3 text-body-md">
          <summary className="flex min-h-11 items-center justify-center gap-1 font-medium text-text-secondary hover:text-text">
            Need help signing in?
            <Glyph name="expand_more" size={20} className="transition-transform group-open:rotate-180" />
          </summary>
          <p className="rounded-row bg-sunken px-4 py-3 text-center text-text-secondary">New here or forgot your password? Ask HR or your Admin to reset it.</p>
        </details>
      </form>
    </SignInFrame>
  );
}
