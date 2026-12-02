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
            When you self-host OpenInterviewer, every stored study, interview, and Worker secret stays in your own
            Cloudflare account. Interview and analysis requests go through your installation&apos;s Cloudflare AI
            Gateway (with logging and caching turned off) to the AI provider you chose. You and your teammates sign in
            by email through Cloudflare Access, while participant links open without an account.
          </p>
        </section>

        <section className="space-y-4 border-t border-ink-300 pt-6">
          <h2 className="font-sans text-[15px] font-semibold text-ink-900">What you need to install it</h2>
          <p className="max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
            To install OpenInterviewer, you need:
          </p>
          <ul className="list-disc space-y-1.5 pl-5 max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
            <li>a Cloudflare account on the Workers Paid plan with Cloudflare Zero Trust enabled</li>
            <li>a custom domain on that Cloudflare account</li>
            <li>an API key from Google Gemini, Anthropic Claude, OpenAI, or OpenRouter</li>
            <li>
              2 Cloudflare AI Gateway tokens (see{' '}
              <a
                href="https://github.com/linxule/openinterviewer/blob/main/docs/install.md#the-2-ai-gateway-tokens"
                className="font-medium text-action underline underline-offset-2"
              >
                the 2 AI Gateway tokens in the install guide
              </a>
              )
            </li>
            <li>the email address of the first installation owner</li>
            <li>git and Node.js 24.19 or newer on your computer</li>
          </ul>
        </section>

        <section className="divide-y divide-ink-300 border-t border-ink-300">
          <div className="py-6">
            <h2 className="font-sans text-[15px] font-semibold text-ink-900">Keep your secrets apart</h2>
            <p className="mt-2 max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
              Store your provider keys, AI Gateway tokens, and operator credentials in a password manager. Do not reuse
              tokens across accounts or environments.
            </p>
          </div>
          <div className="py-6">
            <h2 className="font-sans text-[15px] font-semibold text-ink-900">Install guide</h2>
            <p className="mt-2 max-w-measure font-sans text-[15px] leading-[24px] text-ink-700">
              The install guide takes you step by step from a Cloudflare account to your first sign-in. It also links to
              the operator runbook for updates, backups, and restores.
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
