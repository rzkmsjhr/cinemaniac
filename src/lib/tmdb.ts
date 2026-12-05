import {
  DEFAULT_TMDB_KEY,
  HOME_COLLECTIONS,
  HOME_NETWORKS,
  HOME_STUDIOS,
  SURPRISE_GENRES,
  TMDB_BASE,
  TV_GENRE_MAP,
} from './constants';
import { loadExtrasCache, saveExtrasCache } from './storage';
import type {
  CollectionSummary,
  EpisodeItem,
  MediaItem,
  MediaType,
  NetworkStudioItem,
  SearchFilters,
  TitleDetailsResponse,
} from './types';

function getApiKey(): string {
  return String(import.meta.env.PUBLIC_TMDB_API_KEY || '').trim() || DEFAULT_TMDB_KEY;
}

export function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function releaseStatus(
  item: Pick<MediaItem, 'releaseDate'> | null | undefined
): { date: string; short: string; long: string } | null {
  const date = item?.releaseDate || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= todayISO()) return null;
  const parsed = new Date(`${date}T00:00:00`);
  const shortDate = parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const longDate = parsed.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  return {
    date,
    short: `Out ${shortDate}`,
    long: `Releases ${longDate}`,
  };
}

export async function tmdbGet<T = Record<string, unknown>>(
  path: string,
  params?: Record<string, string | number | undefined | null>
): Promise<T> {
  const url = new URL(`${TMDB_BASE}${path}`);
  url.searchParams.set('api_key', getApiKey());
  url.searchParams.set('include_adult', 'false');
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }
  const res = await fetch(url.toString());
  if (!res.ok) {
    throw new Error(`TMDB responded with HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export function normalizeItem(raw: Record<string, unknown>, fallbackType?: MediaType | null): MediaItem {
  const rawMedia = raw.media_type as string | undefined;
  let mediaType: MediaType = 'movie';
  if (rawMedia === 'tv' || rawMedia === 'movie' || rawMedia === 'person') {
    mediaType = rawMedia;
  } else if (fallbackType) {
    mediaType = fallbackType;
  } else if (raw.known_for_department || raw.profile_path !== undefined) {
    mediaType = 'person';
  } else if (raw.first_air_date) {
    mediaType = 'tv';
  }

  const title = String(raw.title || raw.name || 'Untitled');
  const releaseDate = String(raw.release_date || raw.first_air_date || '');
  const year = releaseDate ? releaseDate.slice(0, 4) : mediaType === 'person' ? 'Person' : 'TBA';
  const voteAverage = typeof raw.vote_average === 'number' ? raw.vote_average : 0;
  const rating = voteAverage > 0 ? voteAverage.toFixed(1) : 'NR';
  const popularity = typeof raw.popularity === 'number' ? raw.popularity : 0;

  let genreIds: number[] = [];
  if (Array.isArray(raw.genre_ids)) {
    genreIds = raw.genre_ids.filter((id): id is number => typeof id === 'number');
  } else if (Array.isArray(raw.genres)) {
    genreIds = (raw.genres as Array<{ id: number }>).map((g) => g.id);
  }

  const posterPath =
    mediaType === 'person'
      ? String(raw.profile_path || '')
      : String(raw.poster_path || '');

  return {
    id: Number(raw.id),
    mediaType,
    title,
    year,
    releaseDate,
    rating,
    voteAverage,
    popularity,
    overview: String(raw.overview || ''),
    posterPath,
    backdropPath: String(raw.backdrop_path || ''),
    genreIds,
    department: raw.known_for_department ? String(raw.known_for_department) : undefined,
  };
}

function normalizeQuery(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function rankSearchItems(items: MediaItem[], query: string): MediaItem[] {
  const q = normalizeQuery(query);
  const compactQ = q.replace(/\s+/g, '');
  return [...items].sort((a, b) => {
    const ta = normalizeQuery(a.title);
    const tb = normalizeQuery(b.title);
    const score = (t: string, item: MediaItem): number => {
      let s = 0;
      if (t === q || t.replace(/\s+/g, '') === compactQ) s += 1000;
      else if (t.startsWith(q)) s += 500;
      else if (t.includes(q)) s += 200;
      if (item.posterPath) s += 30;
      s += Math.min(item.popularity, 200) * 0.2;
      return s;
    };
    return score(tb, b) - score(ta, a);
  });
}

export async function searchTmdb(
  query: string,
  page: number,
  filters: SearchFilters
): Promise<{ items: MediaItem[]; page: number; totalPages: number }> {
  const trimmed = query.trim();
  const typeFilter = filters.type;

  if (page === 1 && typeFilter === 'all') {
    const [multi, movies, shows] = await Promise.all([
      tmdbGet<{ results: Array<Record<string, unknown>>; total_pages: number }>('/search/multi', {
        query: trimmed,
        page: 1,
      }),
      tmdbGet<{ results: Array<Record<string, unknown>> }>('/search/movie', {
        query: trimmed,
        page: 1,
      }).catch(() => ({ results: [] })),
      tmdbGet<{ results: Array<Record<string, unknown>> }>('/search/tv', {
        query: trimmed,
        page: 1,
      }).catch(() => ({ results: [] })),
    ]);

    const seen = new Set<string>();
    const merged: MediaItem[] = [];
    const pushRaw = (r: Record<string, unknown>, forced?: MediaType) => {
      const item = normalizeItem(r, forced);
      const key = `${item.mediaType}:${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(item);
    };

    for (const r of multi.results || []) pushRaw(r);
    for (const r of movies.results || []) pushRaw(r, 'movie');
    for (const r of shows.results || []) pushRaw(r, 'tv');

    return {
      items: applyFiltersToItems(rankSearchItems(merged, trimmed), filters),
      page: 1,
      totalPages: Math.min(multi.total_pages || 1, 20),
    };
  }

  const endpoint =
    typeFilter === 'movie'
      ? '/search/movie'
      : typeFilter === 'tv'
      ? '/search/tv'
      : typeFilter === 'person'
      ? '/search/person'
      : '/search/multi';

  const data = await tmdbGet<{ results: Array<Record<string, unknown>>; page: number; total_pages: number }>(
    endpoint,
    { query: trimmed, page }
  );

  const forced = typeFilter === 'all' ? null : typeFilter;
  const items = (data.results || []).map((r) => normalizeItem(r, forced));
  return {
    items: applyFiltersToItems(items, filters),
    page: data.page || page,
    totalPages: Math.min(data.total_pages || 1, 20),
  };
}

export function applyFiltersToItems(items: MediaItem[], filters: SearchFilters): MediaItem[] {
  let out = items.filter((item) => {
    if (filters.type !== 'all' && item.mediaType !== filters.type) return false;
    if (filters.genre) {
      const gId = Number(filters.genre);
      const tvAlt = TV_GENRE_MAP[filters.genre] ? Number(TV_GENRE_MAP[filters.genre]) : null;
      if (
        item.genreIds.indexOf(gId) === -1 &&
        (tvAlt === null || item.genreIds.indexOf(tvAlt) === -1)
      ) {
        return false;
      }
    }
    if (filters.year) {
      if (filters.year === 'older') {
        const y = Number(item.year);
        if (!Number.isFinite(y) || y >= 2020) return false;
      } else if (item.year !== filters.year) {
        return false;
      }
    }
    return true;
  });

  if (filters.sort === 'popularity') {
    out = [...out].sort((a, b) => b.popularity - a.popularity);
  } else if (filters.sort === 'rating') {
    out = [...out].sort((a, b) => b.voteAverage - a.voteAverage);
  } else if (filters.sort === 'newest') {
    out = [...out].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
  }

  return out;
}

export async function fetchFeedPage(
  feed: string,
  page: number,
  filters: SearchFilters
): Promise<{ items: MediaItem[]; page: number; totalPages: number }> {
  const hasFilterOverride = Boolean(filters.genre || filters.year || (filters.sort !== 'relevance'));
  const typeTarget: 'movie' | 'tv' =
    filters.type === 'tv' || (filters.type === 'all' && feed === 'tv_popular') ? 'tv' : 'movie';

  if (filters.type === 'person') {
    const res = await tmdbGet<{ results: Array<Record<string, unknown>>; page: number; total_pages: number }>(
      '/person/popular',
      { page }
    );
    return {
      items: (res.results || []).map((r) => normalizeItem(r, 'person')),
      page: res.page || page,
      totalPages: Math.min(res.total_pages || 1, 20),
    };
  }

  if (hasFilterOverride) {
    const genreId =
      typeTarget === 'tv' && filters.genre && TV_GENRE_MAP[filters.genre]
        ? TV_GENRE_MAP[filters.genre]
        : filters.genre;

    let sortBy = 'popularity.desc';
    if (filters.sort === 'rating' || feed === 'top_rated') sortBy = 'vote_average.desc';
    else if (filters.sort === 'newest') {
      sortBy = typeTarget === 'tv' ? 'first_air_date.desc' : 'primary_release_date.desc';
    }

    const params: Record<string, string | number | undefined> = {
      with_genres: genreId || undefined,
      sort_by: sortBy,
      'vote_count.gte': sortBy === 'vote_average.desc' ? 150 : undefined,
      page,
    };

    if (filters.year && filters.year !== 'older') {
      if (typeTarget === 'tv') params.first_air_date_year = filters.year;
      else params.primary_release_year = filters.year;
    } else if (filters.year === 'older') {
      if (typeTarget === 'tv') params['first_air_date.lte'] = '2019-12-31';
      else params['primary_release_date.lte'] = '2019-12-31';
    }

    const res = await tmdbGet<{ results: Array<Record<string, unknown>>; page: number; total_pages: number }>(
      `/discover/${typeTarget}`,
      params
    );
    return {
      items: (res.results || []).map((r) => normalizeItem(r, typeTarget)),
      page: res.page || page,
      totalPages: Math.min(res.total_pages || 1, 20),
    };
  }

  let path = '/trending/all/week';
  let fallback: MediaType | null = null;
  if (feed === 'now_playing') {
    path = '/movie/now_playing';
    fallback = 'movie';
  } else if (feed === 'top_rated') {
    path = '/movie/top_rated';
    fallback = 'movie';
  } else if (feed === 'tv_popular') {
    path = '/tv/popular';
    fallback = 'tv';
  } else if (filters.type === 'movie') {
    path = '/trending/movie/week';
    fallback = 'movie';
  } else if (filters.type === 'tv') {
    path = '/trending/tv/week';
    fallback = 'tv';
  }

  const res = await tmdbGet<{ results: Array<Record<string, unknown>>; page: number; total_pages: number }>(
    path,
    { page }
  );
  const items = (res.results || [])
    .filter((r) => r.media_type !== 'person')
    .map((r) => normalizeItem(r, fallback));

  return {
    items,
    page: res.page || page,
    totalPages: Math.min(res.total_pages || 1, 20),
  };
}

export async function fetchTitleDetails(
  id: number,
  mediaType: 'movie' | 'tv'
): Promise<TitleDetailsResponse> {
  return tmdbGet<TitleDetailsResponse>(`/${mediaType}/${id}`, {
    append_to_response: 'credits,videos,recommendations,external_ids',
  });
}

export async function fetchTvSeason(tvId: number, seasonNumber: number): Promise<EpisodeItem[]> {
  const data = await tmdbGet<{ episodes?: EpisodeItem[] }>(`/tv/${tvId}/season/${seasonNumber}`);
  return Array.isArray(data.episodes) ? data.episodes : [];
}

export async function fetchPersonCredits(personId: number): Promise<{
  name: string;
  department: string;
  biography: string;
  credits: MediaItem[];
}> {
  const data = await tmdbGet<{
    name?: string;
    known_for_department?: string;
    biography?: string;
    combined_credits?: { cast?: Array<Record<string, unknown>>; crew?: Array<Record<string, unknown>> };
  }>(`/person/${personId}`, { append_to_response: 'combined_credits' });

  const rawCredits = [
    ...(data.combined_credits?.cast || []),
    ...(data.combined_credits?.crew || []),
  ];
  const seen = new Set<string>();
  const credits: MediaItem[] = [];
  for (const r of rawCredits) {
    const m = normalizeItem(r);
    if (m.mediaType === 'person') continue;
    const key = `${m.mediaType}:${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    credits.push(m);
  }
  credits.sort((a, b) => b.popularity - a.popularity);

  return {
    name: data.name || 'Person',
    department: data.known_for_department || '',
    biography: data.biography || '',
    credits,
  };
}

export async function fetchHomeExtras(): Promise<{
  networks: NetworkStudioItem[];
  studios: NetworkStudioItem[];
  collections: CollectionSummary[];
}> {
  const cached = loadExtrasCache<{
    networks: NetworkStudioItem[];
    studios: NetworkStudioItem[];
    collections: CollectionSummary[];
  }>();
  if (cached && cached.networks?.length && cached.collections?.length) {
    return cached;
  }

  const today = new Date().toISOString().slice(0, 10);

  const [networks, studios, collections] = await Promise.all([
    Promise.all(
      HOME_NETWORKS.map(async (n) => {
        try {
          const d = await tmdbGet<{ logo_path?: string | null }>(`/network/${n.id}`);
          const logo = n.logo || d.logo_path || '';
          return logo ? ({ id: n.id, name: n.name, kind: 'network', logo } as NetworkStudioItem) : null;
        } catch {
          return null;
        }
      })
    ),
    Promise.all(
      HOME_STUDIOS.map(async (s) => {
        try {
          const d = await tmdbGet<{ logo_path?: string | null }>(`/company/${s.id}`);
          return d.logo_path
            ? ({ id: s.id, name: s.name, kind: 'studio', logo: d.logo_path } as NetworkStudioItem)
            : null;
        } catch {
          return null;
        }
      })
    ),
    Promise.all(
      HOME_COLLECTIONS.map(async (cid) => {
        try {
          const d = await tmdbGet<{
            id: number;
            name: string;
            backdrop_path?: string | null;
            parts?: Array<{ release_date?: string }>;
          }>(`/collection/${cid}`);
          const released = (d.parts || []).filter((p) => p.release_date && p.release_date <= today).length;
          if (!d.id || !d.backdrop_path || !released) return null;
          return {
            id: d.id,
            name: d.name,
            backdrop: d.backdrop_path,
            count: released,
          } as CollectionSummary;
        } catch {
          return null;
        }
      })
    ),
  ]);

  const result = {
    networks: networks.filter((x): x is NetworkStudioItem => Boolean(x)),
    studios: studios.filter((x): x is NetworkStudioItem => Boolean(x)),
    collections: collections.filter((x): x is CollectionSummary => Boolean(x)),
  };

  saveExtrasCache(result);
  return result;
}

export async function fetchBrandCatalog(
  kind: 'network' | 'studio',
  id: number,
  page: number
): Promise<{ items: MediaItem[]; page: number; totalPages: number }> {
  if (kind === 'network') {
    const res = await tmdbGet<{ results: Array<Record<string, unknown>>; page: number; total_pages: number }>(
      '/discover/tv',
      { with_networks: id, sort_by: 'popularity.desc', page }
    );
    return {
      items: (res.results || []).map((r) => normalizeItem(r, 'tv')),
      page: res.page || page,
      totalPages: Math.min(res.total_pages || 1, 20),
    };
  }
  const res = await tmdbGet<{ results: Array<Record<string, unknown>>; page: number; total_pages: number }>(
    '/discover/movie',
    { with_companies: id, sort_by: 'popularity.desc', page }
  );
  return {
    items: (res.results || []).map((r) => normalizeItem(r, 'movie')),
    page: res.page || page,
    totalPages: Math.min(res.total_pages || 1, 20),
  };
}

export async function fetchCollectionParts(collectionId: number): Promise<{
  name: string;
  overview: string;
  parts: MediaItem[];
}> {
  const data = await tmdbGet<{
    name?: string;
    overview?: string;
    parts?: Array<Record<string, unknown>>;
  }>(`/collection/${collectionId}`);

  const parts = (data.parts || [])
    .map((p) => normalizeItem(p, 'movie'))
    .sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));

  return {
    name: data.name || 'Collection',
    overview: data.overview || '',
    parts,
  };
}

export async function pickRandomTitle(
  forcedType: 'any' | 'movie' | 'tv',
  genreName: string
): Promise<MediaItem | null> {
  const genreEntry = genreName ? SURPRISE_GENRES.find((g) => g.name === genreName) : null;
  let types: Array<'movie' | 'tv'> = forcedType === 'any' ? ['movie', 'tv'] : [forcedType];
  if (genreEntry) {
    types = types.filter((t) => genreEntry[t] !== null);
  }
  if (!types.length) return null;

  const chosenType = types[Math.floor(Math.random() * types.length)];
  const genreId = genreEntry ? genreEntry[chosenType] : null;

  const first = await tmdbGet<{ total_pages?: number; results?: Array<Record<string, unknown>> }>(
    `/discover/${chosenType}`,
    {
      with_genres: genreId || undefined,
      'vote_count.gte': 100,
      sort_by: 'popularity.desc',
      page: 1,
    }
  );
  const maxPages = Math.min(first.total_pages || 1, 15);
  const randomPage = Math.floor(Math.random() * maxPages) + 1;
  const data =
    randomPage === 1
      ? first
      : await tmdbGet<{ results?: Array<Record<string, unknown>> }>(`/discover/${chosenType}`, {
          with_genres: genreId || undefined,
          'vote_count.gte': 100,
          sort_by: 'popularity.desc',
          page: randomPage,
        });

  const pool = (data.results || [])
    .map((r) => normalizeItem(r, chosenType))
    .filter((item) => Boolean(item.posterPath));

  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}
