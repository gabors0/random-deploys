#!/usr/bin/env node
/**
 * Polite, incremental harvester for live, iframe-embeddable *.vercel.app and *.pages.dev sites.
 *
 * Sources:
 *  - Hacker News Algolia API (time-sliced stories + comments archive)
 *  - GitHub Repository Search API (repos with vercel.app / pages.dev homepages)
 *  - Existing public/sites.json (preserved incrementally; pass --reverify to re-check old entries)
 *
 * Usage:
 *   node scripts/harvest.mjs
 *   TARGET_TOTAL=5000 GITHUB_TOKEN=ghp_... node scripts/harvest.mjs
 *   node scripts/harvest.mjs --reverify
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = path.resolve(__dirname, '../public/sites.json');

const REVERIFY_EXISTING = process.argv.includes('--reverify');
const TARGET_TOTAL = Number(process.env.TARGET_TOTAL || 5000);
const TARGET_PER_HOST = Math.ceil(TARGET_TOTAL / 2);
const FETCH_TIMEOUT_MS = 6000;
const MAX_HTML_BYTES = 48 * 1024;

// Polite per-host limits so we don't trigger Vercel Edge ECONNRESET throttling
const HOST_LIMITS = {
  vercel: { concurrency: 5, delayMs: 180, maxConsecutiveErrors: 20 },
  pages: { concurrency: 12, delayMs: 60, maxConsecutiveErrors: 25 },
};

const BLOCKED_SUBDOMAINS = new Set([
  'vercel.app',
  'pages.dev',
  'www.vercel.app',
  'www.pages.dev',
  'api.vercel.app',
  'docs.vercel.app',
  'status.vercel.app',
  'blog.vercel.app',
  'cdn.pages.dev',
]);

const JUNK_TITLES = new Set([
  '',
  'create next app',
  'next.js app',
  'next.js',
  'next.js starter',
  'tanstack start starter',
  'vite + react',
  'vite + react + ts',
  'vite + ts',
  'vite + vue',
  'vite + vue + ts',
  'vite + svelte',
  'vite + svelte + ts',
  'vite + preact',
  'vite app',
  'react app',
  'svelte app',
  'sveltekit',
  'astro',
  'nuxt',
  'vue app',
  'angular',
  'app',
  'my app',
  'web app',
  'document',
  'index',
  'home',
  'welcome',
  'hello world',
  'untitled',
  'loading',
  'loading...',
  'redirecting...',
  'redirecting',
  'sign in',
  'log in',
  'login',
  'login – vercel',
  'login - vercel',
  'vercel',
  'dashboard',
  'admin',
  'error',
  '404',
  '404: this page could not be found',
  '404 not found',
  '403 forbidden',
  'access denied',
  'page not found',
  'not found',
  'just a moment...',
  'attention required! | cloudflare',
  'cloudflare pages',
  'coming soon',
  'under construction',
  'maintenance',
  'site not found',
]);

const PHISHING_PATTERNS = [
  /metamask|walletconnect|trustwallet|phantom-wallet|seed-?phrase|airdrop-?claim/i,
  /office365|microsoft-?365|outlook-?web|webmail-?login|onedrive-?share/i,
  /dhl-?express|usps-?track|fedex-?deliver|royal-?mail|ups-?parcel/i,
  /paypal-?(?:verify|login|secure)|apple-?id-?(?:verify|locked)|icloud-?(?:verify|login)/i,
  /binance-?(?:login|verify)|coinbase-?(?:login|verify)|ledger-?live/i,
  /verify-?your-?account|account-?suspended|security-?alert-?login/i,
  /\b(?:casino|slot\s*gacor|judol|togel|sbobet|maxwin|poker\s*online|betting)\b/i,
];

const JUNK_BODY_PATTERNS = [
  /DEPLOYMENT_NOT_FOUND/i,
  /This deployment cannot be found/i,
  /Authentication Required/i,
  /Log in to Vercel/i,
  /Sign in to Vercel/i,
  /Vercel Authentication/i,
  /404: This page could not be found/i,
  /Get started by editing\s*<code[^>]*>(?:src\/)?(?:app|pages)\//i,
  /Edit\s*<code[^>]*>src\/App\.(?:tsx|jsx|ts|js)<\/code>\s*and save to test HMR/i,
  /window\.top\.location\s*[!=]=/i,
  /top\.location\.href\s*=/i,
  /if\s*\(\s*(?:window\.)?top\s*!==?\s*(?:window\.)?self\s*\)/i,
  /<meta[^>]+http-equiv=["']?refresh["']?[^>]+url=https?:\/\//i,
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function detectHostType(hostname) {
  const lower = hostname.toLowerCase();
  if (BLOCKED_SUBDOMAINS.has(lower)) return null;
  if (lower.endsWith('.vercel.app')) return 'vercel';
  if (lower.endsWith('.pages.dev')) return 'pages';
  return null;
}

function isPreviewOrSpamSubdomain(hostname, hostType) {
  const sub = hostname
    .toLowerCase()
    .replace(hostType === 'vercel' ? /\.vercel\.app$/ : /\.pages\.dev$/, '');
  if (!sub || sub.length < 2 || sub.length > 63 || sub.includes('.')) return true;
  if (hostType === 'vercel' && /-git-/.test(sub)) return true;
  if (hostType === 'vercel' && /-[a-z0-9]{9}-[a-z0-9-]+$/.test(sub)) return true;
  if (/^[0-9a-f]{8,}$/.test(sub)) return true;
  if (PHISHING_PATTERNS.some((re) => re.test(sub))) return true;
  return false;
}

function normalizeCandidateUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let trimmed = raw.trim().replace(/[),.;'"<>]+$/, '');
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-z0-9-]+\.(vercel\.app|pages\.dev)/i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    } else {
      return null;
    }
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.protocol = 'https:';
    const hostname = u.hostname.toLowerCase();
    const hostType = detectHostType(hostname);
    if (!hostType) return null;
    if (isPreviewOrSpamSubdomain(hostname, hostType)) return null;

    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_|^ref$|^fbclid$|^gclid$/i.test(key)) u.searchParams.delete(key);
    }
    const normalized =
      u.pathname === '/' && !u.search ? `https://${hostname}` : u.toString();

    return {
      url: normalized,
      hostname,
      hostType,
      subdomain: hostname.replace(
        hostType === 'vercel' ? /\.vercel\.app$/ : /\.pages\.dev$/,
        '',
      ),
    };
  } catch {
    return null;
  }
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function isEmbeddableHeaders(headers) {
  const xfo = (headers.get('x-frame-options') || '').toLowerCase().trim();
  if (
    xfo &&
    (xfo.includes('deny') || xfo.includes('sameorigin') || xfo.includes('allow-from'))
  ) {
    return false;
  }
  const csp = headers.get('content-security-policy') || '';
  if (csp) {
    const match = csp.match(/frame-ancestors\s+([^;]+)/i);
    if (match) {
      const tokens = match[1].trim().toLowerCase().split(/\s+/);
      if (!tokens.includes('*')) return false;
    }
  }
  return true;
}

function hasBlockingMetaCsp(html) {
  const metaMatch = html.match(
    /<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/i,
  );
  if (!metaMatch) return false;
  const contentMatch = metaMatch[0].match(/content=["']([^"']+)["']/i);
  if (!contentMatch) return false;
  const faMatch = contentMatch[1].match(/frame-ancestors\s+([^;]+)/i);
  if (!faMatch) return false;
  return !faMatch[1].trim().toLowerCase().split(/\s+/).includes('*');
}

function extractMeta(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch =
    html.match(
      /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
    ) ||
    html.match(
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i,
    );
  const descMatch =
    html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i,
    ) ||
    html.match(
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i,
    ) ||
    html.match(
      /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i,
    ) ||
    html.match(
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i,
    );

  return {
    title: decodeHtmlEntities(titleMatch?.[1] || ogTitleMatch?.[1] || ''),
    description: decodeHtmlEntities(descMatch?.[1] || ''),
  };
}

async function readPartialText(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    // ignore partial stream abort
  } finally {
    reader.cancel().catch(() => {});
  }
  const combined = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const remaining = combined.length - offset;
    if (remaining <= 0) break;
    const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
    combined.set(slice, offset);
    offset += slice.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

async function fetchJson(url, headers = {}, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'random-deploys-harvester/2.1',
      Accept: 'application/json',
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function fetchText(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'random-deploys-harvester/2.1' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

async function loadPhishingBlocklist() {
  const blocked = new Set();
  try {
    const text = await fetchText('https://openphish.com/feed.txt', 10000);
    for (const line of text.split(/\r?\n/)) {
      try {
        const host = new URL(line.trim()).hostname.toLowerCase();
        if (host.endsWith('.vercel.app') || host.endsWith('.pages.dev')) {
          blocked.add(host);
        }
      } catch {
        // ignore invalid line
      }
    }
  } catch (err) {
    console.warn(`[Blocklist] OpenPhish skipped: ${err.message}`);
  }
  console.log(`Loaded ${blocked.size} blocked vercel.app/pages.dev hosts from OpenPhish.`);
  return blocked;
}

async function collectFromHackerNewsStories(hostDomain) {
  const results = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const startYear = hostDomain === 'pages.dev' ? 2021 : 2020;
  const windows = [];
  for (let y = startYear; y <= new Date().getUTCFullYear(); y++) {
    const h1Start = Math.floor(Date.UTC(y, 0, 1) / 1000);
    const h1End = Math.floor(Date.UTC(y, 6, 1) / 1000);
    const h2End = Math.floor(Date.UTC(y + 1, 0, 1) / 1000);
    if (h1Start < nowSec) windows.push([h1Start, Math.min(h1End, nowSec)]);
    if (h1End < nowSec) windows.push([h1End, Math.min(h2End, nowSec)]);
  }

  for (const [from, to] of windows) {
    for (let page = 0; page < 10; page++) {
      try {
        const url =
          `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(hostDomain)}` +
          `&restrictSearchableAttributes=url&tags=story&hitsPerPage=100&page=${page}` +
          `&numericFilters=created_at_i>=${from},created_at_i<${to}`;
        const data = await fetchJson(url);
        if (!data.hits || data.hits.length === 0) break;
        for (const hit of data.hits) {
          const norm = normalizeCandidateUrl(hit.url);
          if (!norm) continue;
          const cleanTitle = (hit.title || '').replace(/^Show HN:\s*/i, '').trim();
          results.push({
            ...norm,
            fallbackTitle: cleanTitle,
            fallbackDescription: '',
            source: 'hn',
            sourceUrl: `https://news.ycombinator.com/item?id=${hit.objectID}`,
            score: hit.points || 0,
            priority: 3,
          });
        }
        if (page + 1 >= (data.nbPages || 1)) break;
      } catch (err) {
        console.warn(`[HN stories ${hostDomain}] ${err.message}`);
        break;
      }
    }
  }
  console.log(`  [HN stories] ${hostDomain}: ${results.length} hits`);
  return results;
}

async function collectFromHackerNewsComments(hostDomain) {
  const results = [];
  const urlRe = new RegExp(
    `https?:\\/\\/[a-z0-9-]+\\.${hostDomain.replace('.', '\\.')}(?:\\/[^\\s"'<>)]*)?`,
    'gi',
  );
  for (let page = 0; page < 10; page++) {
    try {
      const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(hostDomain)}&tags=comment&hitsPerPage=100&page=${page}`;
      const data = await fetchJson(url);
      if (!data.hits || data.hits.length === 0) break;
      for (const hit of data.hits) {
        const text = decodeHtmlEntities(hit.comment_text || '');
        const matches = text.match(urlRe) || [];
        for (const m of matches) {
          const norm = normalizeCandidateUrl(m);
          if (!norm) continue;
          results.push({
            ...norm,
            fallbackTitle: '',
            fallbackDescription: '',
            source: 'hn',
            sourceUrl: `https://news.ycombinator.com/item?id=${hit.objectID}`,
            score: 0,
            priority: 2,
          });
        }
      }
      if (page + 1 >= (data.nbPages || 1)) break;
    } catch (err) {
      console.warn(`[HN comments ${hostDomain}] ${err.message}`);
      break;
    }
  }
  console.log(`  [HN comments] ${hostDomain}: ${results.length} links`);
  return results;
}

async function fetchGitHubSearch(url, headers) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'random-deploys-harvester/2.1',
        Accept: 'application/vnd.github+json',
        ...headers,
      },
      signal: AbortSignal.timeout(15000),
    });

    if (res.status === 403 || res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after') || 0);
      const resetEpoch = Number(res.headers.get('x-ratelimit-reset') || 0);
      const waitMs = retryAfter
        ? retryAfter * 1000
        : resetEpoch
          ? Math.max(2000, resetEpoch * 1000 - Date.now() + 1000)
          : 15000;
      if (attempt === 0 && waitMs <= 65000) {
        console.log(`  [GitHub] rate limit reached, waiting ${(waitMs / 1000).toFixed(1)}s...`);
        await sleep(waitMs);
        continue;
      }
      throw new Error(`HTTP ${res.status} rate limited`);
    }

    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res.json();
  }
  throw new Error(`Failed after retry for ${url}`);
}

async function collectFromGitHub(hostDomain) {
  const results = [];
  const headers = {};
  const hasToken = Boolean(process.env.GITHUB_TOKEN);
  if (hasToken) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const targetHostType = hostDomain === 'pages.dev' ? 'pages' : 'vercel';
  const urlInDescRe = new RegExp(
    `https?:\\/\\/[a-z0-9-]+\\.${hostDomain.replace('.', '\\.')}(?:\\/[^\\s"'<>)]*)?`,
    'gi',
  );

  const queries =
    hostDomain === 'pages.dev'
      ? hasToken
        ? [
            { q: `topic:cloudflare-pages stars:>10`, sort: 'stars', pages: 5 },
            { q: `topic:cloudflare-pages stars:2..10`, sort: 'stars', pages: 5 },
            { q: `topic:cloudflare-pages stars:0..1`, sort: 'updated', pages: 6 },
            { q: `"pages.dev" stars:>25`, sort: 'stars', pages: 5 },
            { q: `"pages.dev" stars:5..25`, sort: 'stars', pages: 5 },
            { q: `"pages.dev" stars:2..4`, sort: 'stars', pages: 5 },
            { q: `"pages.dev" stars:1`, sort: 'updated', pages: 6 },
            { q: `"pages.dev" stars:0`, sort: 'updated', pages: 6 },
            { q: `"cloudflare pages" stars:>5`, sort: 'stars', pages: 4 },
            { q: `"cloudflare pages" stars:1..5`, sort: 'updated', pages: 4 },
            { q: `topic:cloudflare-workers stars:>5`, sort: 'stars', pages: 3 },
          ]
        : [
            { q: `topic:cloudflare-pages stars:>5`, sort: 'stars', pages: 2 },
            { q: `"pages.dev" stars:>5`, sort: 'stars', pages: 2 },
            { q: `"pages.dev" stars:1..5`, sort: 'updated', pages: 2 },
          ]
      : hasToken
        ? [
            { q: `"vercel.app" stars:>100`, sort: 'stars', pages: 4 },
            { q: `"vercel.app" stars:30..100`, sort: 'stars', pages: 4 },
            { q: `"vercel.app" stars:10..29`, sort: 'stars', pages: 4 },
            { q: `"vercel.app" stars:4..9`, sort: 'stars', pages: 4 },
            { q: `"vercel.app" game OR tool OR visualizer OR canvas stars:>1`, sort: 'stars', pages: 3 },
            { q: `"vercel.app" interactive OR simulation OR music OR synth stars:>1`, sort: 'stars', pages: 3 },
          ]
        : [
            { q: `"vercel.app" stars:>25`, sort: 'stars', pages: 2 },
            { q: `"vercel.app" stars:5..25`, sort: 'stars', pages: 2 },
          ];

  const reqDelayMs = hasToken ? 2150 : 6500;

  for (const { q, sort, pages } of queries) {
    for (let page = 1; page <= pages; page++) {
      try {
        const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=${sort}&order=desc&per_page=100&page=${page}`;
        const data = await fetchGitHubSearch(url, headers);
        if (!data.items || data.items.length === 0) break;
        for (const repo of data.items) {
          if (repo.archived || repo.disabled) continue;
          const candidateUrls = [];
          if (repo.homepage) candidateUrls.push(repo.homepage);
          if (repo.description) {
            const matches = repo.description.match(urlInDescRe);
            if (matches) candidateUrls.push(...matches);
          }
          for (const rawUrl of candidateUrls) {
            const norm = normalizeCandidateUrl(rawUrl);
            if (!norm || norm.hostType !== targetHostType) continue;
            results.push({
              ...norm,
              fallbackTitle: repo.name,
              fallbackDescription: repo.description || '',
              source: 'github',
              sourceUrl: repo.html_url,
              stars: repo.stargazers_count || 0,
              priority: 4,
            });
          }
        }
        if (data.items.length < 100) break;
        await sleep(reqDelayMs);
      } catch (err) {
        console.warn(`[GitHub ${hostDomain}] ${err.message}`);
        break;
      }
    }
  }
  console.log(`  [GitHub] ${hostDomain}: ${results.length} hits`);
  return results;
}

async function loadExistingSites() {
  try {
    const raw = await fs.readFile(OUTPUT_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.sites)) return [];
    return parsed.sites;
  } catch {
    return [];
  }
}

async function verifyCandidate(candidate, blocklist, stats) {
  if (blocklist.has(candidate.hostname)) {
    stats.blocklisted++;
    return { ok: false, networkError: false };
  }

  try {
    const res = await fetch(candidate.url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.status !== 200) {
      stats.non200++;
      res.body?.cancel().catch(() => {});
      return { ok: false, networkError: false };
    }

    const finalNorm = normalizeCandidateUrl(res.url);
    if (!finalNorm || finalNorm.hostType !== candidate.hostType) {
      stats.redirectedAway++;
      res.body?.cancel().catch(() => {});
      return { ok: false, networkError: false };
    }

    if (blocklist.has(finalNorm.hostname)) {
      stats.blocklisted++;
      res.body?.cancel().catch(() => {});
      return { ok: false, networkError: false };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/html')) {
      stats.nonHtml++;
      res.body?.cancel().catch(() => {});
      return { ok: false, networkError: false };
    }

    if (!isEmbeddableHeaders(res.headers)) {
      stats.frameBlocked++;
      res.body?.cancel().catch(() => {});
      return { ok: false, networkError: false };
    }

    const html = await readPartialText(res, MAX_HTML_BYTES);
    if (!html || html.length < 180) {
      stats.junkOrEmpty++;
      return { ok: false, networkError: false };
    }
    if (hasBlockingMetaCsp(html)) {
      stats.frameBlocked++;
      return { ok: false, networkError: false };
    }

    for (const pattern of JUNK_BODY_PATTERNS) {
      if (pattern.test(html)) {
        stats.junkOrEmpty++;
        return { ok: false, networkError: false };
      }
    }

    const meta = extractMeta(html);
    const cleanedMetaTitle = meta.title.trim();
    const isJunkMetaTitle = JUNK_TITLES.has(cleanedMetaTitle.toLowerCase());

    let finalTitle = !isJunkMetaTitle ? cleanedMetaTitle : '';
    if (
      !finalTitle &&
      candidate.fallbackTitle &&
      !JUNK_TITLES.has(candidate.fallbackTitle.toLowerCase())
    ) {
      finalTitle = candidate.fallbackTitle.trim();
    }
    if (!finalTitle || finalTitle.length < 2) {
      stats.junkTitle++;
      return { ok: false, networkError: false };
    }

    const combinedText = `${finalTitle} ${meta.description} ${finalNorm.subdomain}`;
    if (PHISHING_PATTERNS.some((re) => re.test(combinedText))) {
      stats.spamOrPhish++;
      return { ok: false, networkError: false };
    }

    if (finalTitle.length > 100) finalTitle = `${finalTitle.slice(0, 97).trim()}...`;
    let finalDesc = (meta.description || candidate.fallbackDescription || '').trim();
    if (finalDesc.length > 220) finalDesc = `${finalDesc.slice(0, 217).trim()}...`;

    stats.verified++;
    return {
      ok: true,
      networkError: false,
      site: {
        id: `${finalNorm.hostType}:${finalNorm.subdomain}`,
        url: finalNorm.url,
        host: finalNorm.hostType,
        subdomain: finalNorm.subdomain,
        title: finalTitle,
        description: finalDesc,
        source: candidate.source,
        ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
        ...(candidate.stars ? { stars: candidate.stars } : {}),
      },
    };
  } catch {
    stats.networkError++;
    return { ok: false, networkError: true };
  }
}

async function verifyHostPool(hostType, candidates, existingKept, targetCount, blocklist, stats) {
  const { concurrency, delayMs, maxConsecutiveErrors } = HOST_LIMITS[hostType];
  const verified = [...existingKept];
  const seenIds = new Set(existingKept.map((s) => s.id));
  let index = 0;
  let checked = 0;
  let consecutiveNetErrors = 0;
  let tripped = false;

  async function worker() {
    while (index < candidates.length && verified.length < targetCount && !tripped) {
      const i = index++;
      const res = await verifyCandidate(candidates[i], blocklist, stats);
      checked++;

      if (res.networkError) {
        consecutiveNetErrors++;
        if (consecutiveNetErrors >= maxConsecutiveErrors) {
          tripped = true;
          console.warn(
            `  [${hostType}] Circuit breaker tripped after ${consecutiveNetErrors} consecutive network errors (rate limit protection). Keeping ${verified.length} verified sites.`,
          );
          break;
        }
      } else {
        consecutiveNetErrors = 0;
      }

      if (res.ok && res.site && !seenIds.has(res.site.id) && verified.length < targetCount) {
        seenIds.add(res.site.id);
        verified.push(res.site);
      }

      if (checked % 150 === 0) {
        console.log(
          `  [${hostType}] checked ${checked}/${candidates.length} -> ${verified.length}/${targetCount} verified`,
        );
      }

      if (delayMs > 0) await sleep(delayMs);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, candidates.length) }, worker),
  );
  console.log(
    `  [${hostType}] finished: checked ${checked}/${candidates.length} -> ${verified.length} total verified`,
  );
  return verified;
}

async function main() {
  const startedAt = Date.now();
  console.log(
    `Harvesting target=${TARGET_TOTAL} (${TARGET_PER_HOST} vercel.app + ${TARGET_PER_HOST} pages.dev) [reverify=${REVERIFY_EXISTING}]...`,
  );

  const [
    blocklist,
    existingSites,
    hnStoriesVercel,
    hnStoriesPages,
    hnCommentsVercel,
    hnCommentsPages,
    ghResults,
  ] = await Promise.all([
    loadPhishingBlocklist(),
    loadExistingSites(),
    collectFromHackerNewsStories('vercel.app'),
    collectFromHackerNewsStories('pages.dev'),
    collectFromHackerNewsComments('vercel.app'),
    collectFromHackerNewsComments('pages.dev'),
    (async () => {
      // Run GitHub queries sequentially so we stay cleanly under GitHub's 30 req/min Search API limit
      const pages = await collectFromGitHub('pages.dev');
      const vercel = await collectFromGitHub('vercel.app');
      return { pages, vercel };
    })(),
  ]);
  const ghPages = ghResults.pages;
  const ghVercel = ghResults.vercel;

  const keptVercel = [];
  const keptPages = [];
  const skipHostnames = new Set();

  if (!REVERIFY_EXISTING) {
    for (const s of existingSites) {
      const norm = normalizeCandidateUrl(s.url);
      if (!norm || blocklist.has(norm.hostname)) continue;
      if (JUNK_TITLES.has((s.title || '').trim().toLowerCase())) continue;
      skipHostnames.add(norm.hostname);
      if (s.host === 'vercel') keptVercel.push(s);
      else if (s.host === 'pages') keptPages.push(s);
    }
    console.log(
      `Preserving ${keptVercel.length} existing vercel.app + ${keptPages.length} existing pages.dev sites (incremental mode).`,
    );
  }

  const existingCandidates = REVERIFY_EXISTING
    ? existingSites
        .map((s) => {
          const norm = normalizeCandidateUrl(s.url);
          if (!norm) return null;
          return {
            ...norm,
            fallbackTitle: s.title || '',
            fallbackDescription: s.description || '',
            source: s.source || 'curated',
            sourceUrl: s.sourceUrl || '',
            stars: s.stars || 0,
            score: 0,
            priority: 5,
          };
        })
        .filter(Boolean)
    : [];

  const byHostname = new Map();
  for (const item of [
    ...existingCandidates,
    ...ghVercel,
    ...ghPages,
    ...hnStoriesVercel,
    ...hnStoriesPages,
    ...hnCommentsVercel,
    ...hnCommentsPages,
  ]) {
    if (skipHostnames.has(item.hostname)) continue;
    const prev = byHostname.get(item.hostname);
    if (!prev) {
      byHostname.set(item.hostname, item);
      continue;
    }
    const prevRank =
      (prev.priority || 0) * 1000 +
      (prev.stars || 0) * 2 +
      (prev.score || 0) +
      (prev.fallbackDescription ? 25 : 0);
    const nextRank =
      (item.priority || 0) * 1000 +
      (item.stars || 0) * 2 +
      (item.score || 0) +
      (item.fallbackDescription ? 25 : 0);
    if (nextRank > prevRank) {
      byHostname.set(item.hostname, {
        ...item,
        fallbackDescription: item.fallbackDescription || prev.fallbackDescription,
        fallbackTitle: item.fallbackTitle || prev.fallbackTitle,
      });
    }
  }

  const sortByQuality = (a, b) =>
    (b.priority || 0) - (a.priority || 0) ||
    (b.stars || 0) + (b.score || 0) - ((a.stars || 0) + (a.score || 0));

  const vercelCandidates = [...byHostname.values()]
    .filter((c) => c.hostType === 'vercel')
    .sort(sortByQuality);
  const pagesCandidates = [...byHostname.values()]
    .filter((c) => c.hostType === 'pages')
    .sort(sortByQuality);

  console.log(
    `New candidates to verify: ${vercelCandidates.length} vercel.app, ${pagesCandidates.length} pages.dev`,
  );

  const stats = {
    verified: 0,
    non200: 0,
    networkError: 0,
    redirectedAway: 0,
    nonHtml: 0,
    frameBlocked: 0,
    junkOrEmpty: 0,
    junkTitle: 0,
    spamOrPhish: 0,
    blocklisted: 0,
  };

  const [verifiedVercel, verifiedPages] = await Promise.all([
    verifyHostPool('vercel', vercelCandidates, keptVercel, TARGET_PER_HOST, blocklist, stats),
    verifyHostPool('pages', pagesCandidates, keptPages, TARGET_PER_HOST, blocklist, stats),
  ]);

  const sites = [...verifiedVercel, ...verifiedPages].sort((a, b) =>
    a.subdomain.localeCompare(b.subdomain),
  );

  const bySource = {};
  for (const s of sites) {
    bySource[s.source] = (bySource[s.source] || 0) + 1;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    counts: {
      total: sites.length,
      vercel: verifiedVercel.length,
      pages: verifiedPages.length,
    },
    sites,
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(payload), 'utf8');

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\n=== Harvest Summary (${elapsedSec}s) ===`);
  console.log(
    `Saved: ${sites.length} sites (${verifiedVercel.length} vercel.app, ${verifiedPages.length} pages.dev)`,
  );
  console.log('By source:', bySource);
  console.log('Filtered out (new checks):', stats);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
