# Repository Guidance

## Build and Site Conventions

- For build or publish tasks, read `docs/agent-workflow.md`; Cloudflare Pages deploys `dist/` from `main`.
- Keep user-facing copy in Chinese and preserve `lang="zh-CN"`.
- Use GA4 measurement ID `G-LP5EB2HW33`.
- New animations must respect `prefers-reduced-motion`; verify affected UI at 375px width.

## Publishing

When asked to push, publish, deploy, or put the site online, read `docs/agent-workflow.md` and use `scripts/publish-main.sh`.

Use `--include-untracked` only after checking that every untracked file is intended source content. Generated files such as `dist/` and `assets/site-search-index.json` must not be committed.


When the user asks to put the site online or finish a release, add verification options for this release's
two public URLs, the changed text, and any changed asset. The script waits for those checks after push:

Verification option examples are in `docs/agent-workflow.md`.

Do not call a release complete until these checks pass. Search-engine recrawl or indexing remains unverified
unless it is measured separately.
