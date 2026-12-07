import Link from 'next/link';
import { Label, Page, QUIET_LINK, TextLink, Wordmark } from '@/components/ui';

const INSTALL_GUIDE = 'https://github.com/linxule/openinterviewer/blob/main/docs/install.md';

export default function SelfHostPage() {
  return (
    <main className="min-h-dvh bg-paper-0">
      <Page className="py-8 md:py-10">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <Link href="/" aria-label="OpenInterviewer" className="inline-flex min-h-11 items-center md:min-h-10">
            <Wordmark />
          </Link>
          <TextLink href="/">Back home</TextLink>
        </header>

        <div className="max-w-measure space-y-16 pb-16 pt-20 md:pt-28">
          <section className="space-y-5">
            <Label className="block">Self-host OpenInterviewer</Label>
            <h1 className="max-w-[18ch] text-balance font-sans text-title text-ink-900">
              Run OpenInterviewer on your own Cloudflare account
            </h1>
            <p className="font-sans text-prose text-ink-700">
              When you self-host OpenInterviewer, every stored study, interview, and Worker secret stays in your own
              Cloudflare account. Interview and analysis requests go through your installation&apos;s Cloudflare AI
              Gateway (with logging and caching turned off) to the AI provider you chose. You and your teammates sign in
              by email through Cloudflare Access, while participant links open without an account.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-sans text-heading text-ink-900">What you need to install it</h2>
            <p className="font-sans text-body text-ink-700">To install OpenInterviewer, you need:</p>
            <ul className="list-disc space-y-1.5 pl-5 font-sans text-body text-ink-700">
              <li>a Cloudflare account on the Workers Paid plan with Cloudflare Zero Trust enabled</li>
              <li>a custom domain on that Cloudflare account</li>
              <li>an API key from Google Gemini, Anthropic Claude, OpenAI, or OpenRouter</li>
              <li>
                2 Cloudflare AI Gateway tokens (see{' '}
                <a href={`${INSTALL_GUIDE}#the-2-ai-gateway-tokens`} className="font-medium text-action underline underline-offset-2">
                  the 2 AI Gateway tokens in the install guide
                </a>
                )
              </li>
              <li>the email address of the first installation owner</li>
              <li>git and Node.js 24.19 or newer on your computer</li>
            </ul>
          </section>

          <section className="space-y-3">
            <h2 className="font-sans text-heading text-ink-900">Keep your secrets apart</h2>
            <p className="font-sans text-body text-ink-700">
              Store your provider keys, AI Gateway tokens, and operator credentials in a password manager. Do not reuse
              tokens across accounts or environments.
            </p>
          </section>

          <section className="space-y-3">
            <h2 className="font-sans text-heading text-ink-900">Install guide</h2>
            <p className="font-sans text-body text-ink-700">
              The install guide takes you step by step from a Cloudflare account to your first sign-in. It also links to
              the operator runbook for updates, backups, and restores.
            </p>
            <a href={INSTALL_GUIDE} className={QUIET_LINK}>Open the install guide</a>
          </section>
        </div>
      </Page>
    </main>
  );
}
