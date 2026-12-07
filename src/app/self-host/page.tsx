import Link from 'next/link';
import { INSTALL_GUIDE, InstallRequirements } from '@/components/InstallRequirements';
import { Label, Page, QUIET_LINK, TextLink, Wordmark } from '@/components/ui';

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
            <InstallRequirements />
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
