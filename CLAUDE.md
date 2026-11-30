# OpenInterviewer

`AGENTS.md` is the one guide every coding agent shares: design rules, architecture, trust boundaries, navigation and verification. It is imported here so Claude Code loads it with this file. `README.md` and the guides it links in `docs/` own user and operator setup.

@AGENTS.md

Do not duplicate durable project guidance here: duplicated instructions drift. Preserve the Next-managed block below when editing this file.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
