import Link from 'next/link';
import { Label, Page, Wordmark } from '@/components/ui';

export default function SelfHostPage() {
  return (
    <main className="min-h-dvh bg-paper-0">
      <Page className="space-y-16 py-12 md:py-20">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Link href="/" aria-label="OpenInterviewer" className="inline-flex min-h-11 items-center md:min-h-10">
            <Wordmark />
          </Link>
          <Link
            href="/"
            className="font-sans text-[13px] text-ink-500 underline underline-offset-2 hover:text-ink-900"
          >
            Back home
          </Link>
        </div>

        <section className="space-y-3">
          <div><Label>Self-host OpenInterviewer</Label></div>
          <h1 className="font-sans text-[24px] font-semibold leading-[32px] text-ink-900 md:text-[32px] md:leading-[40px]">
            Run OpenInterviewer on your own Cloudflare account
          </h1>
          <p className="max-w-measure font-sans text-[17px] leading-[28px] text-ink-700">
            Self-hosting means OpenInterviewer runs in your own Cloudflare account. Your studies, interviews and
            credentials stay there, and every AI request goes through your own Cloudflare AI Gateway. Researchers
            sign in with their email address through Cloudflare Access, while participant links open directly
            without an account.
          </p>
        </section>

        <section className="space-y-4 border-t border-ink-300 pt-6">
          <h2 className="font-sans text-[15px] font-semibold text-ink-900">What you need</h2>
          <p className="max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
            A Cloudflare account on the Workers Paid plan with Cloudflare Zero Trust (Access) enabled, a custom
            domain on that account, an API key from Google Gemini, Anthropic Claude, OpenAI or OpenRouter, 2
            Cloudflare AI Gateway tokens, and a computer with git and Node.js 24.19 or newer.
          </p>
        </section>

        <section className="divide-y divide-ink-300 border-t border-ink-300">
          <div className="py-6">
            <h2 className="font-sans text-[15px] font-semibold text-ink-900">Keep your secrets apart</h2>
            <p className="mt-2 max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
              Keep your provider keys, AI Gateway tokens, and the operator token the installer writes somewhere
              safe such as a password manager. Do not reuse tokens across accounts or environments.
            </p>
          </div>
          <div className="py-6">
            <h2 className="font-sans text-[15px] font-semibold text-ink-900">Install guide</h2>
            <p className="mt-2 max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
              The install guide takes you step by step from a Cloudflare account to your first sign-in. The
              operator runbook it links to covers updates, backups and repairs.
            </p>
            <a
              href="https://github.com/linxule/openinterviewer/blob/main/docs/install.md"
              className="mt-3 inline-block font-sans text-[13px] font-medium text-action underline underline-offset-2"
            >
              Open the install guide
            </a>
          </div>
        </section>
      </Page>
    </main>
  );
}
