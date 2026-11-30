'use client';

import React from 'react';
import { useRouter } from 'next/navigation';
import { Button, ExternalLink } from '@/components/ui';

const Settings: React.FC = () => {
  const router = useRouter();

  return (
    <div>
      <h1 className="font-sans text-[24px] font-semibold leading-[32px] text-ink-900">Self-hosted settings</h1>
      <p className="mt-1 font-sans text-[13px] text-ink-500">This instance is configured by its operator.</p>

      <div className="mt-6 space-y-4 bg-paper-2 p-5">
        <p className="font-sans text-[15px] leading-[24px] text-ink-700">
          API keys and signing secrets are read from this deployment&apos;s
          environment. They cannot be viewed or changed in the browser.
        </p>
        <p className="font-sans text-[13px] text-ink-500">
          Run <code className="font-mono text-ink-900">npm run setup:check</code> from the project directory,
          then update the named variables in your hosting environment and redeploy.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="quiet" onClick={() => router.push('/self-host')}>
            Open self-host guide
          </Button>
          <ExternalLink
            href="/api/health/ready"
            className="rounded-sm border border-ink-300 bg-transparent px-4 py-2 font-sans text-[15px] font-medium text-ink-900 transition-colors hover:bg-paper-2"
          >
            View readiness status
          </ExternalLink>
        </div>
      </div>
    </div>
  );
};

export default Settings;
