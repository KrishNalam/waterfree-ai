"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { createClient } from "@/lib/supabase/client";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent, creds = { email, password }) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await createClient().auth.signInWithPassword(creds);
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    router.push("/");
    router.refresh();
  }

  return (
    <div className="card" style={{ maxWidth: 380, margin: "3rem auto" }}>
      <h1 style={{ marginTop: 0 }}>Sign in</h1>
      <form onSubmit={onSubmit} style={{ display: "grid", gap: ".75rem" }}>
        <label>
          Email
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        {error ? <p className="error" role="alert">{error}</p> : null}
      </form>
      <div className="muted" style={{ marginTop: "1rem" }}>
        <p style={{ margin: 0 }}>Demo login: demo-a@example.com / demo-a-password</p>
        <button
          type="button"
          style={{ marginTop: ".5rem" }}
          disabled={busy}
          onClick={(e) => onSubmit(e, { email: "demo-a@example.com", password: "demo-a-password" })}
        >
          Use demo account
        </button>
      </div>
    </div>
  );
}
