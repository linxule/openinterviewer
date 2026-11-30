'use client';

import React, { useState, useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Field, Label, Notice, Rule } from '@/components/ui';

const Login: React.FC = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // False while the installation's configuration cannot be resolved (the
  // readiness view then reports no transport); the sign-in route refuses then too.
  const [available, setAvailable] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    fetch('/api/config/readiness')
      .then(res => res.json())
      .then(data => setAvailable(typeof data.aiTransport === 'string'))
      .catch(() => setAvailable(false))
      .finally(() => setLoaded(true));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const response = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });

      const data = await response.json();

      if (!response.ok) {
        setError(data.error || 'Authentication failed');
        return;
      }

      // Redirect to studies on success (validate to prevent open redirect)
      const rawRedirect = searchParams.get('redirect') || '/studies';
      const redirect = rawRedirect.startsWith('/') && !rawRedirect.startsWith('//')
        ? rawRedirect
        : '/studies';
      router.push(redirect);
    } catch {
      setError('Connection error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  if (!loaded) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-paper-0">
        <p className="font-sans text-[15px] text-ink-500">Loading…</p>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper-0 px-4 py-12">
      <div className="w-full max-w-sm">
        <div>
          <Label>Researcher access</Label>
          <h1 className="font-sans text-[24px] font-semibold leading-[32px] text-ink-900">Researcher Login</h1>
          <p className="mt-1 font-sans text-[13px] text-ink-500">
            {available
              ? 'Enter your admin password to access the dashboard'
              : 'Sign-in is unavailable because this server is not configured.'}
          </p>
        </div>
        <Rule className="my-6" />

        {error && (
          <Notice tone="error" eyebrow="Sign-in failed" className="mb-4">
            <p className="mt-1 font-sans text-[13px] text-ink-700">
              {error}
            </p>
          </Notice>
        )}

        {available ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <Field label="Password" htmlFor="password">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter admin password"
                autoFocus
                className="w-full"
              />
            </Field>

            <Button type="submit" variant="primary" disabled={!password.trim() || loading} className="w-full">
              {loading ? 'Logging in...' : 'Login'}
            </Button>
          </form>
        ) : null}

        <Rule className="mt-6" />
        <button
          type="button"
          onClick={() => router.push('/')}
          className="mt-6 block min-h-11 font-sans text-[13px] text-ink-500 hover:text-ink-900"
        >
          Back home
        </button>
      </div>
    </main>
  );
};

export default Login;
