import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Dices,
  ExternalLink,
  EyeOff,
  HelpCircle,
  History,
  Info,
  MoreVertical,
  RotateCw,
  Star,
  X,
} from 'lucide-react';
import type { HostFilter, SiteEntry, SitesDataset } from './types';
import {
  displayHostname,
  filterSites,
  getInitialSiteParam,
  loadHiddenIds,
  loadSavedIds,
  persistHiddenIds,
  persistSavedIds,
  shuffleArray,
  syncSiteParam,
} from './utils/deck';

type DrawerTab = 'history' | 'saved' | 'browse';

const REPO_URL = 'https://github.com/gabors0/random-deploys';

function GitHubIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.4-5.26 5.68.41.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

export default function App() {
  const [dataset, setDataset] = useState<SitesDataset | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [filter, setFilter] = useState<HostFilter>('all');

  const [history, setHistory] = useState<SiteEntry[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [iframeKey, setIframeKey] = useState<number>(0);

  const [isLoadingFrame, setIsLoadingFrame] = useState<boolean>(false);
  const [isSlowLoad, setIsSlowLoad] = useState<boolean>(false);

  const [savedIds, setSavedIds] = useState<Set<string>>(() => loadSavedIds());
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => loadHiddenIds());

  const [copied, setCopied] = useState<boolean>(false);
  const [infoOpen, setInfoOpen] = useState<boolean>(false);
  const [moreOpen, setMoreOpen] = useState<boolean>(false);
  const [aboutOpen, setAboutOpen] = useState<boolean>(false);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('history');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [drawerLimit, setDrawerLimit] = useState<number>(150);

  // Shuffled deck per host filter so the user never hits repeats until exhausting the pool
  const decksRef = useRef<Record<HostFilter, SiteEntry[]>>({
    all: [],
    vercel: [],
    pages: [],
  });
  const slowTimerRef = useRef<number | null>(null);
  const infoWrapRef = useRef<HTMLDivElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  const currentSite = historyIndex >= 0 ? history[historyIndex] ?? null : null;

  const counts = useMemo(() => {
    const sites = dataset?.sites ?? [];
    const visible = sites.filter((s) => !hiddenIds.has(s.id));
    return {
      all: visible.length,
      vercel: visible.filter((s) => s.host === 'vercel').length,
      pages: visible.filter((s) => s.host === 'pages').length,
    };
  }, [dataset, hiddenIds]);

  const startFrameLoading = useCallback(() => {
    setIsLoadingFrame(true);
    setIsSlowLoad(false);
    if (slowTimerRef.current) window.clearTimeout(slowTimerRef.current);
    slowTimerRef.current = window.setTimeout(() => {
      setIsSlowLoad(true);
    }, 7000);
  }, []);

  const stopFrameLoading = useCallback(() => {
    setIsLoadingFrame(false);
    setIsSlowLoad(false);
    if (slowTimerRef.current) {
      window.clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
    }
  }, []);

  const navigateToSite = useCallback(
    (site: SiteEntry) => {
      setInfoOpen(false);
      setMoreOpen(false);
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIndex + 1);
        return [...sliced, site];
      });
      setHistoryIndex((prev) => prev + 1);
      setIframeKey((k) => k + 1);
      startFrameLoading();
      syncSiteParam(site);
    },
    [historyIndex, startFrameLoading],
  );

  const drawNextFromDeck = useCallback(
    (targetFilter: HostFilter, excludeId?: string, overrideHidden?: ReadonlySet<string>): SiteEntry | null => {
      if (!dataset) return null;
      const activeHidden = overrideHidden ?? hiddenIds;
      let deck = decksRef.current[targetFilter].filter((s) => !activeHidden.has(s.id));

      if (deck.length === 0) {
        const pool = filterSites(dataset.sites, targetFilter, activeHidden);
        if (pool.length === 0) return null;
        deck = shuffleArray(pool);
      }

      let nextIndex = deck.findIndex((s) => s.id !== excludeId);
      if (nextIndex === -1) nextIndex = 0;

      const [picked] = deck.splice(nextIndex, 1);
      decksRef.current[targetFilter] = deck;
      return picked ?? null;
    },
    [dataset, hiddenIds],
  );

  const rollRandom = useCallback(
    (targetFilter: HostFilter = filter, overrideHidden?: ReadonlySet<string>) => {
      const picked = drawNextFromDeck(targetFilter, currentSite?.id, overrideHidden);
      if (picked) {
        navigateToSite(picked);
      }
    },
    [filter, drawNextFromDeck, currentSite?.id, navigateToSite],
  );

  const goBack = useCallback(() => {
    if (historyIndex <= 0) return;
    const nextIdx = historyIndex - 1;
    const site = history[nextIdx];
    if (!site) return;
    setInfoOpen(false);
    setHistoryIndex(nextIdx);
    setIframeKey((k) => k + 1);
    startFrameLoading();
    syncSiteParam(site);
  }, [historyIndex, history, startFrameLoading]);

  const goForward = useCallback(() => {
    if (historyIndex >= history.length - 1) {
      rollRandom();
      return;
    }
    const nextIdx = historyIndex + 1;
    const site = history[nextIdx];
    if (!site) return;
    setInfoOpen(false);
    setHistoryIndex(nextIdx);
    setIframeKey((k) => k + 1);
    startFrameLoading();
    syncSiteParam(site);
  }, [historyIndex, history, rollRandom, startFrameLoading]);

  const handleFilterChange = useCallback(
    (nextFilter: HostFilter) => {
      setFilter(nextFilter);
      if (!currentSite || (nextFilter !== 'all' && currentSite.host !== nextFilter)) {
        rollRandom(nextFilter);
      }
    },
    [currentSite, rollRandom],
  );

  const handleReload = useCallback(() => {
    if (!currentSite) return;
    setIframeKey((k) => k + 1);
    startFrameLoading();
  }, [currentSite, startFrameLoading]);

  const toggleSave = useCallback(
    (site: SiteEntry | null = currentSite) => {
      if (!site) return;
      setSavedIds((prev) => {
        const next = new Set(prev);
        if (next.has(site.id)) {
          next.delete(site.id);
        } else {
          next.add(site.id);
        }
        persistSavedIds(next);
        return next;
      });
    },
    [currentSite],
  );

  const hideCurrentSite = useCallback(() => {
    if (!currentSite) return;
    const nextHidden = new Set(hiddenIds);
    nextHidden.add(currentSite.id);
    setHiddenIds(nextHidden);
    persistHiddenIds(nextHidden);
    rollRandom(filter, nextHidden);
  }, [currentSite, hiddenIds, filter, rollRandom]);

  const resetHidden = useCallback(() => {
    const empty = new Set<string>();
    setHiddenIds(empty);
    persistHiddenIds(empty);
    decksRef.current = { all: [], vercel: [], pages: [] };
  }, []);

  const copyCurrentUrl = useCallback(async () => {
    if (!currentSite) return;
    try {
      await navigator.clipboard.writeText(currentSite.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard errors
    }
  }, [currentSite]);

  // Initial dataset fetch
  useEffect(() => {
    let cancelled = false;
    fetch('/sites.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load site index (${res.status})`);
        return res.json() as Promise<SitesDataset>;
      })
      .then((data) => {
        if (cancelled) return;
        setDataset(data);

        const initialParam = getInitialSiteParam()?.toLowerCase();
        const visible = filterSites(data.sites, 'all', loadHiddenIds());
        let firstSite: SiteEntry | undefined;

        if (initialParam) {
          firstSite = data.sites.find(
            (s) => displayHostname(s).toLowerCase() === initialParam || s.url.toLowerCase() === initialParam,
          );
        }

        const shuffled = shuffleArray(visible);
        if (!firstSite) {
          firstSite = shuffled.shift();
        } else {
          const idx = shuffled.findIndex((s) => s.id === firstSite?.id);
          if (idx !== -1) shuffled.splice(idx, 1);
        }
        decksRef.current.all = shuffled;

        if (firstSite) {
          setHistory([firstSite]);
          setHistoryIndex(0);
          setIframeKey(1);
          startFrameLoading();
          syncSiteParam(firstSite);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setFetchError(err instanceof Error ? err.message : 'Unable to load sites.json');
        }
      });

    return () => {
      cancelled = true;
      if (slowTimerRef.current) window.clearTimeout(slowTimerRef.current);
    };
  }, [startFrameLoading]);

  // Close popovers on outside click
  useEffect(() => {
    if (!infoOpen && !moreOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (infoOpen && infoWrapRef.current && !infoWrapRef.current.contains(e.target as Node)) {
        setInfoOpen(false);
      }
      if (moreOpen && moreWrapRef.current && !moreWrapRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [infoOpen, moreOpen]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        if (e.key === 'Escape') {
          setDrawerOpen(false);
          setAboutOpen(false);
          setInfoOpen(false);
          setMoreOpen(false);
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Escape') {
        setDrawerOpen(false);
        setAboutOpen(false);
        setInfoOpen(false);
        setMoreOpen(false);
        return;
      }

      if (e.code === 'Space' || e.key.toLowerCase() === 'r') {
        e.preventDefault();
        rollRandom();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goForward();
      } else if (e.key.toLowerCase() === 'o' && currentSite) {
        window.open(currentSite.url, '_blank', 'noopener,noreferrer');
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        toggleSave();
      } else if (e.key === '1') {
        handleFilterChange('all');
      } else if (e.key === '2') {
        handleFilterChange('vercel');
      } else if (e.key === '3') {
        handleFilterChange('pages');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rollRandom, goBack, goForward, currentSite, toggleSave, handleFilterChange]);

  const savedSites = useMemo(() => {
    if (!dataset) return [];
    return dataset.sites.filter((s) => savedIds.has(s.id));
  }, [dataset, savedIds]);

  const drawerSites = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list: SiteEntry[];
    if (drawerTab === 'history') {
      list = [...history].reverse();
    } else if (drawerTab === 'saved') {
      list = savedSites;
    } else {
      list = filterSites(dataset?.sites ?? [], filter, hiddenIds);
    }
    if (!q) return list;
    return list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.subdomain.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [drawerTab, history, savedSites, dataset, filter, hiddenIds, searchQuery]);

  const isSaved = currentSite ? savedIds.has(currentSite.id) : false;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="brand"
            onClick={() => setAboutOpen(true)}
            title="About random-deploys & keyboard shortcuts"
          >
            <span className="brand-mark" aria-hidden="true">
              <span className="mark-vercel" />
              <span className="mark-pages" />
            </span>
            <span className="brand-name">random-deploys</span>
          </button>

          <button
            type="button"
            className="btn-primary"
            onClick={() => rollRandom()}
            disabled={!dataset || counts[filter] === 0}
            title="Load a random site (Space)"
          >
            <Dices size={15} />
            <span>Random</span>
            <span className="kbd">Space</span>
          </button>

          <div className="nav-group">
            <button
              type="button"
              className="icon-btn"
              onClick={goBack}
              disabled={historyIndex <= 0}
              title="Previous site (←)"
              aria-label="Previous site"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="icon-btn nav-forward-btn"
              onClick={goForward}
              disabled={!dataset || counts[filter] === 0}
              title={historyIndex < history.length - 1 ? 'Next site (→)' : 'Random next site (→)'}
              aria-label="Next site"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        <div className="site-pill-wrap" ref={infoWrapRef}>
          <button
            type="button"
            className="site-pill"
            onClick={() => {
              if (!currentSite) return;
              setMoreOpen(false);
              setInfoOpen((v) => !v);
            }}
            title="View site details"
          >
            {currentSite ? (
              <>
                <span className={`host-tag ${currentSite.host}`}>
                  <span className="host-tag-symbol">
                    {currentSite.host === 'vercel' ? '▲' : '●'}
                  </span>
                  <span className="host-tag-label">
                    {currentSite.host === 'vercel' ? 'vercel.app' : 'pages.dev'}
                  </span>
                </span>
                <span className="site-meta-inline">
                  <span className="site-title">{currentSite.title}</span>
                  <span className="site-host-url">{displayHostname(currentSite)}</span>
                </span>
                <Info size={14} className="site-pill-info-icon" />
              </>
            ) : (
              <span className="site-title" style={{ color: 'var(--text-muted)' }}>
                {fetchError ? 'Error loading index' : 'Loading verified sites…'}
              </span>
            )}
          </button>

          {infoOpen && currentSite && (
            <div className="popover" role="dialog" aria-label="Site information">
              <div className="popover-header">
                <div style={{ minWidth: 0 }}>
                  <h3 className="popover-title">{currentSite.title}</h3>
                  <a
                    className="popover-url"
                    href={currentSite.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {currentSite.url}
                  </a>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setInfoOpen(false)}
                  aria-label="Close site info"
                >
                  <X size={15} />
                </button>
              </div>

              {currentSite.description && <p className="popover-desc">{currentSite.description}</p>}

              <div className="popover-footer">
                <span>
                  {currentSite.sourceUrl ? (
                    <a
                      className="source-link"
                      href={currentSite.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {currentSite.source === 'github' ? 'GitHub Repo' : 'Hacker News Thread'}
                      {currentSite.stars ? (
                        <>
                          {' · '}
                          <Star size={12} /> {currentSite.stars.toLocaleString()}
                        </>
                      ) : null}
                      <ExternalLink size={12} />
                    </a>
                  ) : (
                    <span>Verified embeddable deployment</span>
                  )}
                </span>
                <span className={`host-tag ${currentSite.host}`}>
                  {currentSite.host === 'vercel' ? '▲ vercel.app' : '● pages.dev'}
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="topbar-right">
          <div className="filter-group" role="group" aria-label="Host filter">
            <button
              type="button"
              className={`filter-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => handleFilterChange('all')}
              title="All sites (1)"
            >
              All <span className="filter-count">{counts.all}</span>
            </button>
            <button
              type="button"
              className={`filter-btn ${filter === 'vercel' ? 'active' : ''}`}
              onClick={() => handleFilterChange('vercel')}
              title="Only *.vercel.app (2)"
            >
              vercel <span className="filter-count">{counts.vercel}</span>
            </button>
            <button
              type="button"
              className={`filter-btn ${filter === 'pages' ? 'active' : ''}`}
              onClick={() => handleFilterChange('pages')}
              title="Only *.pages.dev (3)"
            >
              pages <span className="filter-count">{counts.pages}</span>
            </button>
          </div>

          <button
            type="button"
            className="icon-btn desktop-only-btn"
            onClick={handleReload}
            disabled={!currentSite}
            title="Reload iframe"
            aria-label="Reload iframe"
          >
            <RotateCw size={15} className={isLoadingFrame ? 'spin' : undefined} />
          </button>

          <button
            type="button"
            className={`icon-btn ${isSaved ? 'saved' : ''}`}
            onClick={() => toggleSave()}
            disabled={!currentSite}
            title={isSaved ? 'Remove bookmark (S)' : 'Bookmark site (S)'}
            aria-label="Toggle bookmark"
          >
            <Bookmark size={15} fill={isSaved ? 'currentColor' : 'none'} />
          </button>

          <button
            type="button"
            className={`icon-btn desktop-only-btn ${copied ? 'copied' : ''}`}
            onClick={copyCurrentUrl}
            disabled={!currentSite}
            title="Copy site URL"
            aria-label="Copy site URL"
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>

          {currentSite ? (
            <a
              className="icon-btn tablet-up-btn"
              href={currentSite.url}
              target="_blank"
              rel="noopener noreferrer"
              title="Open in new tab (O)"
              aria-label="Open in new tab"
            >
              <ExternalLink size={15} />
            </a>
          ) : (
            <button
              type="button"
              className="icon-btn tablet-up-btn"
              disabled
              aria-label="Open in new tab"
            >
              <ExternalLink size={15} />
            </button>
          )}

          <button
            type="button"
            className="icon-btn desktop-only-btn"
            onClick={hideCurrentSite}
            disabled={!currentSite}
            title="Skip & hide broken site"
            aria-label="Skip and hide broken site"
          >
            <EyeOff size={15} />
          </button>

          <button
            type="button"
            className={`icon-btn ${drawerOpen ? 'active' : ''}`}
            onClick={() => {
              setMoreOpen(false);
              setInfoOpen(false);
              setDrawerOpen((v) => !v);
            }}
            title="History, bookmarks & directory"
            aria-label="Open history and bookmarks"
          >
            <History size={15} />
            {savedIds.size > 0 && <span className="badge-dot">{savedIds.size}</span>}
          </button>

          <a
            className="icon-btn desktop-only-btn"
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            title="View on GitHub"
            aria-label="View on GitHub"
          >
            <GitHubIcon size={15} />
          </a>

          <button
            type="button"
            className="icon-btn desktop-only-btn"
            onClick={() => setAboutOpen(true)}
            title="Shortcuts & info"
            aria-label="Shortcuts and info"
          >
            <HelpCircle size={15} />
          </button>

          <div className="more-wrap" ref={moreWrapRef}>
            <button
              type="button"
              className={`icon-btn more-btn ${moreOpen ? 'active' : ''}`}
              onClick={() => {
                setInfoOpen(false);
                setMoreOpen((v) => !v);
              }}
              title="More actions & filters"
              aria-label="More actions and filters"
              aria-expanded={moreOpen}
            >
              <MoreVertical size={16} />
            </button>

            {moreOpen && (
              <div className="more-menu" role="menu" aria-label="More actions">
                <div className="more-menu-section more-menu-filters">
                  <div className="more-menu-label">Host pool</div>
                  <div className="drawer-filter-row" role="group" aria-label="Host filter">
                    <button
                      type="button"
                      className={`filter-btn ${filter === 'all' ? 'active' : ''}`}
                      onClick={() => {
                        handleFilterChange('all');
                        setMoreOpen(false);
                      }}
                    >
                      All <span className="filter-count">{counts.all}</span>
                    </button>
                    <button
                      type="button"
                      className={`filter-btn ${filter === 'vercel' ? 'active' : ''}`}
                      onClick={() => {
                        handleFilterChange('vercel');
                        setMoreOpen(false);
                      }}
                    >
                      vercel <span className="filter-count">{counts.vercel}</span>
                    </button>
                    <button
                      type="button"
                      className={`filter-btn ${filter === 'pages' ? 'active' : ''}`}
                      onClick={() => {
                        handleFilterChange('pages');
                        setMoreOpen(false);
                      }}
                    >
                      pages <span className="filter-count">{counts.pages}</span>
                    </button>
                  </div>
                </div>

                <div className="more-menu-list">
                  <button
                    type="button"
                    className="more-menu-item mobile-only-item"
                    onClick={() => {
                      goForward();
                      setMoreOpen(false);
                    }}
                    disabled={!dataset || counts[filter] === 0}
                  >
                    <ChevronRight size={15} />
                    <span>Next site</span>
                  </button>

                  {currentSite && (
                    <a
                      className="more-menu-item mobile-only-item"
                      href={currentSite.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setMoreOpen(false)}
                    >
                      <ExternalLink size={15} />
                      <span>Open in new tab</span>
                    </a>
                  )}

                  <button
                    type="button"
                    className="more-menu-item"
                    onClick={() => {
                      handleReload();
                      setMoreOpen(false);
                    }}
                    disabled={!currentSite}
                  >
                    <RotateCw size={15} />
                    <span>Reload frame</span>
                  </button>

                  <button
                    type="button"
                    className="more-menu-item"
                    onClick={() => {
                      copyCurrentUrl();
                      setMoreOpen(false);
                    }}
                    disabled={!currentSite}
                  >
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                    <span>{copied ? 'Copied URL!' : 'Copy site URL'}</span>
                  </button>

                  <button
                    type="button"
                    className="more-menu-item"
                    onClick={() => {
                      hideCurrentSite();
                      setMoreOpen(false);
                    }}
                    disabled={!currentSite}
                  >
                    <EyeOff size={15} />
                    <span>Hide broken site</span>
                  </button>

                  <div className="more-menu-divider" />

                  <a
                    className="more-menu-item"
                    href={REPO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setMoreOpen(false)}
                  >
                    <GitHubIcon size={15} />
                    <span>View on GitHub</span>
                  </a>

                  <button
                    type="button"
                    className="more-menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      setAboutOpen(true);
                    }}
                  >
                    <HelpCircle size={15} />
                    <span>About &amp; shortcuts</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {isLoadingFrame && (
          <div className="load-progress" aria-hidden="true">
            <div className="load-progress-bar" />
          </div>
        )}
      </header>

      <main className="stage">
        {fetchError ? (
          <div className="stage-empty">
            <h2>Couldn&apos;t load the site pool</h2>
            <p>{fetchError}</p>
          </div>
        ) : currentSite ? (
          <>
            <iframe
              key={`${currentSite.id}-${iframeKey}`}
              className="site-iframe"
              src={currentSite.url}
              title={currentSite.title}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
              referrerPolicy="no-referrer"
              onLoad={stopFrameLoading}
              onError={stopFrameLoading}
            />

            {isSlowLoad && (
              <div className="slow-toast" role="status">
                <span>Slow or blank in frame?</span>
                <div className="toast-actions">
                  <a
                    className="btn-subtle"
                    href={currentSite.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open tab <ExternalLink size={12} />
                  </a>
                  <button type="button" className="btn-subtle" onClick={() => rollRandom()}>
                    Next <Dices size={12} />
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="stage-empty">
            <h2>{dataset ? 'No sites left in this filter' : 'Warming up the portal…'}</h2>
            {dataset && hiddenIds.size > 0 && (
              <button type="button" className="btn-primary" onClick={resetHidden}>
                Restore {hiddenIds.size} hidden site{hiddenIds.size === 1 ? '' : 's'}
              </button>
            )}
          </div>
        )}
      </main>

      {drawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <aside className="drawer" aria-label="Sites drawer">
            <div className="drawer-header">
              <div className="drawer-tabs">
                <button
                  type="button"
                  className={`drawer-tab ${drawerTab === 'history' ? 'active' : ''}`}
                  onClick={() => {
                    setDrawerTab('history');
                    setDrawerLimit(150);
                  }}
                >
                  History ({history.length})
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerTab === 'saved' ? 'active' : ''}`}
                  onClick={() => {
                    setDrawerTab('saved');
                    setDrawerLimit(150);
                  }}
                >
                  Saved ({savedSites.length})
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerTab === 'browse' ? 'active' : ''}`}
                  onClick={() => {
                    setDrawerTab('browse');
                    setDrawerLimit(150);
                  }}
                >
                  Directory ({counts[filter]})
                </button>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="drawer-search">
              <input
                type="search"
                placeholder="Filter by title, subdomain, or description..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setDrawerLimit(150);
                }}
              />
              <div className="drawer-filter-row" role="group" aria-label="Filter pool">
                <button
                  type="button"
                  className={`filter-btn ${filter === 'all' ? 'active' : ''}`}
                  onClick={() => handleFilterChange('all')}
                >
                  All <span className="filter-count">{counts.all}</span>
                </button>
                <button
                  type="button"
                  className={`filter-btn ${filter === 'vercel' ? 'active' : ''}`}
                  onClick={() => handleFilterChange('vercel')}
                >
                  vercel.app <span className="filter-count">{counts.vercel}</span>
                </button>
                <button
                  type="button"
                  className={`filter-btn ${filter === 'pages' ? 'active' : ''}`}
                  onClick={() => handleFilterChange('pages')}
                >
                  pages.dev <span className="filter-count">{counts.pages}</span>
                </button>
              </div>
            </div>

            <div className="drawer-list">
              {drawerSites.length === 0 ? (
                <div className="drawer-empty">
                  {drawerTab === 'saved'
                    ? 'No bookmarked sites yet. Press S or click the bookmark icon to save gems.'
                    : 'No matching sites found.'}
                </div>
              ) : (
                <>
                  {drawerSites.slice(0, drawerLimit).map((site, idx) => (
                    <button
                      key={`${drawerTab}-${site.id}-${idx}`}
                      type="button"
                      className={`drawer-item ${currentSite?.id === site.id ? 'current' : ''}`}
                      onClick={() => {
                        navigateToSite(site);
                        setDrawerOpen(false);
                      }}
                    >
                      <div className="drawer-item-body">
                        <div className="drawer-item-title">{site.title}</div>
                        <div className="drawer-item-sub">
                          <span
                            style={{
                              color: site.host === 'vercel' ? '#ffffff' : '#fb923c',
                            }}
                          >
                            {site.host === 'vercel' ? '▲' : '●'}
                          </span>
                          <span>{displayHostname(site)}</span>
                        </div>
                      </div>
                    </button>
                  ))}
                  {drawerSites.length > drawerLimit && (
                    <button
                      type="button"
                      className="btn-subtle"
                      style={{ margin: '8px auto', justifyContent: 'center' }}
                      onClick={() => setDrawerLimit((n) => n + 200)}
                    >
                      Show more ({drawerSites.length - drawerLimit} remaining)
                    </button>
                  )}
                </>
              )}
            </div>

            <div className="drawer-footer">
              <span>
                Pool: {counts.vercel} vercel.app · {counts.pages} pages.dev
              </span>
              {hiddenIds.size > 0 && (
                <button type="button" className="btn-subtle" onClick={resetHidden}>
                  Restore {hiddenIds.size} hidden
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {aboutOpen && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAboutOpen(false);
          }}
        >
          <div className="modal" role="dialog" aria-label="About random-deploys">
            <div className="popover-header">
              <h2>random-deploys</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setAboutOpen(false)}
                aria-label="Close modal"
              >
                <X size={16} />
              </button>
            </div>
            <p>
              A StumbleUpon-style portal for live community projects hosted on{' '}
              <code>*.vercel.app</code> and <code>*.pages.dev</code>. Every site in the pool is
              pre-verified for HTTP 200 and iframe embeddability, and rendered in a sandboxed frame
              so external sites can&apos;t hijack your tab.
            </p>

            <div className="shortcuts-grid">
              <span>Roll a random site</span>
              <span>
                <span className="kbd kbd-dark">Space</span> or{' '}
                <span className="kbd kbd-dark">R</span>
              </span>
              <span>Previous / Next site</span>
              <span>
                <span className="kbd kbd-dark">←</span> / <span className="kbd kbd-dark">→</span>
              </span>
              <span>Bookmark current site</span>
              <span className="kbd kbd-dark">S</span>
              <span>Open current site in new tab</span>
              <span className="kbd kbd-dark">O</span>
              <span>Filter: All / vercel.app / pages.dev</span>
              <span>
                <span className="kbd kbd-dark">1</span> <span className="kbd kbd-dark">2</span>{' '}
                <span className="kbd kbd-dark">3</span>
              </span>
            </div>

            <div className="modal-meta">
              <span>
                {dataset
                  ? `${dataset.counts.total} verified sites (${dataset.counts.vercel} vercel · ${dataset.counts.pages} pages)`
                  : 'Loading index…'}
              </span>
              <a
                className="source-link"
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
              >
                <GitHubIcon size={13} />
                <span>GitHub</span>
                <ExternalLink size={12} />
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
