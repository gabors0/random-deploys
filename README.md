# random-deploys

A StumbleUpon-style random website explorer for live community apps hosted on `*.vercel.app` and `*.pages.dev`, rendered inside a sandboxed iframe viewer.

## Features
- **Verified iframe-ready pool** (`public/sites.json`): pre-checked for HTTP `200`, non-starter HTML, and permissive `X-Frame-Options` / `CSP frame-ancestors` headers.
- **Host filters**: roll across `All`, `*.vercel.app`, or `*.pages.dev` without repeats until the shuffled deck is exhausted.
- **Sandboxed iframe**: blocks top-level navigation hijacking (`allow-top-navigation` omitted) and surfaces a quick fallback helper if a site loads slowly.
- **Navigation & tools**: back/forward history, bookmarks (`localStorage`), searchable directory drawer, deep-linked `?site=` URLs, hide-broken skip, and keyboard shortcuts (`Space`/`R`, `←`/`→`, `S`, `O`, `1`/`2`/`3`).
- **Free Vercel Hobby compatible**: 100% static frontend + optional weekly GitHub Actions refresh (`.github/workflows/refresh-sites.yml`).

## Development

```bash
npm install
npm run dev
```

## Refresh the site index

```bash
npm run harvest
# Optional: pass a GitHub token for higher GitHub Search API rate limits
GITHUB_TOKEN=ghp_... npm run harvest
```

## Deploy to Vercel

Push to GitHub and import the repository in Vercel (framework preset: **Vite**, output directory: `dist`). No environment variables or serverless functions are required.
