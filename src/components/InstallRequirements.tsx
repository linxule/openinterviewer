import { InlineLink } from '@/components/ui';
import { cn } from '@/lib/cn';

export const REPOSITORY = 'https://github.com/linxule/openinterviewer';
export const INSTALL_GUIDE = `${REPOSITORY}/blob/main/docs/install.md`;

/** What an installation needs, as `docs/install.md` lists it: the one list the self-host page and the demo both show. */
export function InstallRequirements({ className }: { className?: string }) {
  return (
    <ul className={cn('list-disc space-y-1.5 pl-5 font-sans text-body text-ink-700', className)}>
      <li>a Cloudflare account on the Workers Paid plan with Cloudflare Zero Trust enabled</li>
      <li>a custom domain on that Cloudflare account</li>
      <li>an API key from Google Gemini, Anthropic Claude, OpenAI, or OpenRouter</li>
      <li>
        2 Cloudflare AI Gateway tokens, as{' '}
        <InlineLink href={`${INSTALL_GUIDE}#the-2-ai-gateway-tokens`}>the install guide describes</InlineLink>
      </li>
      <li>the email address of the first installation owner</li>
      <li>git and Node.js 24.22+ (24.x) or 26.12+ (26.x) on your computer</li>
    </ul>
  );
}
