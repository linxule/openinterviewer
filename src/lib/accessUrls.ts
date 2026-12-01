// Cloudflare Access hostnames and URLs shared by Worker verification and the
// researcher shell. Kept free of jose and Node built-ins so browser components
// can build the sign-out link without bundling cryptographic helpers.

export const ACCESS_ASSERTION_HEADER = 'Cf-Access-Jwt-Assertion';
export const ACCESS_TEAM_DOMAIN_ENV = 'CF_ACCESS_TEAM_DOMAIN';
export const ACCESS_AUD_ENV = 'CF_ACCESS_AUD';
export const ACCESS_OPERATOR_AUD_ENV = 'CF_ACCESS_OPERATOR_AUD';
export const DEV_ACCESS_TEAM_DOMAIN = 'dev-local.cloudflareaccess.com';

/**
 * Exact Cloudflare Zero Trust team hostname: `<team>.cloudflareaccess.com`,
 * single DNS label before `.cloudflareaccess.com`, lowercase ASCII letters,
 * digits and interior hyphens only. Rejects schemes, paths, ports and
 * non-Cloudflare hosts so JWKS fetches can never target an arbitrary origin.
 */
const ACCESS_TEAM_DOMAIN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;

export function accessTeamDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return ACCESS_TEAM_DOMAIN.test(normalized) ? normalized : null;
}

export function accessIssuer(teamDomain: string): string {
  return `https://${teamDomain}`;
}

export function accessCertsUrl(teamDomain: string): string {
  return `https://${teamDomain}/cdn-cgi/access/certs`;
}

export function accessLogoutUrl(teamDomain: unknown): string | null {
  const valid = accessTeamDomain(teamDomain);
  return valid ? `https://${valid}/cdn-cgi/access/logout` : null;
}
