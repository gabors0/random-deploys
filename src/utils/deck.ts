import type { HostFilter, SiteEntry } from '../types';

const SAVED_KEY = 'random-deploys:saved:v1';
const HIDDEN_KEY = 'random-deploys:hidden:v1';

export function shuffleArray<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function filterSites(
  sites: readonly SiteEntry[],
  filter: HostFilter,
  hiddenIds: ReadonlySet<string>,
): SiteEntry[] {
  return sites.filter((site) => {
    if (hiddenIds.has(site.id)) return false;
    if (filter === 'all') return true;
    return site.host === filter;
  });
}

export function displayHostname(site: SiteEntry): string {
  return `${site.subdomain}.${site.host === 'vercel' ? 'vercel.app' : 'pages.dev'}`;
}

export function loadIdSet(key: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((v): v is string => typeof v === 'string'));
    }
  } catch {
    // ignore storage errors
  }
  return new Set();
}

export function saveIdSet(key: string, set: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    // ignore storage errors
  }
}

export function loadSavedIds(): Set<string> {
  return loadIdSet(SAVED_KEY);
}

export function persistSavedIds(set: ReadonlySet<string>): void {
  saveIdSet(SAVED_KEY, set);
}

export function loadHiddenIds(): Set<string> {
  return loadIdSet(HIDDEN_KEY);
}

export function persistHiddenIds(set: ReadonlySet<string>): void {
  saveIdSet(HIDDEN_KEY, set);
}

export function getInitialSiteParam(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('site');
  } catch {
    return null;
  }
}

export function syncSiteParam(site: SiteEntry | null): void {
  try {
    const url = new URL(window.location.href);
    if (site) {
      url.searchParams.set('site', displayHostname(site));
    } else {
      url.searchParams.delete('site');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // ignore history errors
  }
}
