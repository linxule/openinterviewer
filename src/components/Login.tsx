'use client';

import React, { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button, Field, Notice, Wordmark } from '@/components/ui';

const Login: React.FC = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper-0 px-4 py-12">
      <div className="w-full max-w-sm space-y-8">
        <div className="space-y-4">
          <Wordmark size="entry" />
          <div>
            <h1 className="font-sans text-heading text-ink-900">Researcher Login</h1>
            <p className="mt-1 font-sans text-meta text-ink-500">
              Enter your admin password to access the dashboard
            </p>
          </div>
        </div>

        {error && (
          <Notice tone="error" eyebrow="Sign-in failed">
            <p className="mt-1 font-sans text-[13px] text-ink-700">
              {error}
            </p>
          </Notice>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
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

        <button
          type="button"
          onClick={() => router.push('/')}
          className="block min-h-11 font-sans text-meta font-semibold text-action"
        >
          Back home
        </button>
      </div>
    </main>
  );
};

export default Login;
