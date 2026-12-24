export type HostType = 'vercel' | 'pages';
export type HostFilter = 'all' | HostType;

export interface SiteEntry {
  id: string;
  url: string;
  host: HostType;
  subdomain: string;
  title: string;
  description: string;
  source?: string;
  sourceUrl?: string;
  stars?: number;
}

export interface SitesDataset {
  generatedAt: string;
  counts: {
    total: number;
    vercel: number;
    pages: number;
  };
  sites: SiteEntry[];
}
