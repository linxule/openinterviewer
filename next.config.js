const { release } = require('./scripts/release.cjs')
const { PHASE_DEVELOPMENT_SERVER } = require('next/constants')

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  compiler: {
    defineServer: { OPENINTERVIEWER_RELEASE: release() },
  },
  turbopack: {
    root: __dirname,
  },
  async redirects() {
    return [
      { source: '/login', destination: '/studies', permanent: false },
    ]
  },
  // Only 43-character link codes rewrite to the static /p entry route, so
  // /p/interview and /p/api/* resolve directly while the client router's state
  // and request headers never hold the code. The empty `code` query stops Next
  // from appending the source's :code to the rewritten URL.
  async rewrites() {
    return [
      { source: '/p/:code([A-Za-z0-9_-]{43})', destination: '/p?code=' },
    ]
  },
  // Never send a participant link's URL as a Referer.
  async headers() {
    return [
      {
        source: '/p/:code*',
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      },
    ]
  },
}

/**
 * A page file named `page.dev.tsx` is a route under `next dev` only. The phase
 * names the command, so `next build`, and the Cloudflare build that runs it,
 * never sees such a page, whatever NODE_ENV says.
 * @param {string} phase
 * @returns {import('next').NextConfig}
 */
module.exports = (phase) =>
  phase === PHASE_DEVELOPMENT_SERVER
    ? { ...nextConfig, pageExtensions: ['dev.tsx', 'tsx', 'ts', 'jsx', 'js'] }
    : nextConfig
