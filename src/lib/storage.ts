import { SERVERS } from './constants';
import type { AppSettings, HistoryEntry, MediaItem } from './types';

export const STORAGE_SCHEME = 'cinemaniac-color-scheme';
export const STORAGE_KEY = 'cinemaniac-tmdb-key';
export const STORAGE_WATCHLIST = 'cinemaniac-watchlist-v1';
export const STORAGE_HISTORY = 'cinemaniac-history-v1';
export const STORAGE_SERVER = 'cinemaniac-preferred-server';
export const STORAGE_RATINGS = 'cinemaniac-show-ratings';
const STORAGE_EXTRAS_CACHE = 'cinemaniac-home-extras-v1';

const MAX_HISTORY = 24;

export function getCustomTmdbKey(): string {
  try {
    return (localStorage.getItem(STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setCustomTmdbKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) localStorage.setItem(STORAGE_KEY, trimmed);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
}

export function loadWatchlist(): MediaItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_WATCHLIST);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveWatchlist(list: MediaItem[]): void {
  try {
    localStorage.setItem(STORAGE_WATCHLIST, JSON.stringify(list));
  } catch {}
}

export function clearWatchlistStorage(): void {
  try {
    localStorage.removeItem(STORAGE_WATCHLIST);
  } catch {}
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_HISTORY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistory(list: HistoryEntry[]): void {
  try {
    localStorage.setItem(STORAGE_HISTORY, JSON.stringify(list.slice(0, MAX_HISTORY)));
  } catch {}
}

export function clearHistoryStorage(): void {
  try {
    localStorage.removeItem(STORAGE_HISTORY);
  } catch {}
}

export function getHistoryEntry(id: number, mediaType: 'movie' | 'tv'): HistoryEntry | undefined {
  return loadHistory().find((item) => item.id === id && item.mediaType === mediaType);
}

export function upsertHistoryEntry(
  item: MediaItem,
  patch: Partial<Pick<HistoryEntry, 'season' | 'episode' | 'server' | 'currentTime' | 'duration'>>
): HistoryEntry[] {
  if (item.mediaType === 'person') return loadHistory();
  const list = loadHistory();
  const idx = list.findIndex((h) => h.id === item.id && h.mediaType === item.mediaType);
  const existing = idx >= 0 ? list[idx] : null;
  const next: HistoryEntry = {
    id: item.id,
    mediaType: item.mediaType,
    title: item.title,
    year: item.year,
    rating: item.rating,
    overview: item.overview,
    posterPath: item.posterPath,
    backdropPath: item.backdropPath,
    genreIds: item.genreIds,
    season: patch.season ?? existing?.season ?? 1,
    episode: patch.episode ?? existing?.episode ?? 1,
    server: patch.server ?? existing?.server ?? loadSettings().preferredServer,
    currentTime: patch.currentTime ?? existing?.currentTime ?? 0,
    duration: patch.duration ?? existing?.duration ?? 0,
    updatedAt: Date.now(),
  };

  const filtered = list.filter((h) => !(h.id === item.id && h.mediaType === item.mediaType));
  const updated = [next, ...filtered].slice(0, MAX_HISTORY);
  saveHistory(updated);
  return updated;
}

export function removeHistoryEntry(id: number, mediaType: 'movie' | 'tv'): HistoryEntry[] {
  const updated = loadHistory().filter((h) => !(h.id === id && h.mediaType === mediaType));
  saveHistory(updated);
  return updated;
}

export function loadSettings(): AppSettings {
  let preferredServer = SERVERS[0].key;
  let showRatings = true;
  try {
    const savedServer = localStorage.getItem(STORAGE_SERVER);
    if (savedServer && SERVERS.some((s) => s.key === savedServer)) {
      preferredServer = savedServer;
    }
    const savedRatings = localStorage.getItem(STORAGE_RATINGS);
    if (savedRatings === 'false') {
      showRatings = false;
    }
  } catch {}
  return { preferredServer, showRatings };
}

export function savePreferredServer(serverKey: string): void {
  if (!SERVERS.some((s) => s.key === serverKey)) return;
  try {
    localStorage.setItem(STORAGE_SERVER, serverKey);
  } catch {}
}

export function saveShowRatings(show: boolean): void {
  try {
    localStorage.setItem(STORAGE_RATINGS, String(show));
  } catch {}
}

export function resetAllStorage(): void {
  try {
    localStorage.removeItem(STORAGE_WATCHLIST);
    localStorage.removeItem(STORAGE_HISTORY);
    localStorage.removeItem(STORAGE_SERVER);
    localStorage.removeItem(STORAGE_RATINGS);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_EXTRAS_CACHE);
  } catch {}
}

export function buildBackupPayload(): string {
  const settings = loadSettings();
  return JSON.stringify(
    {
      app: 'Cinemaniac',
      version: 1,
      exportedAt: new Date().toISOString(),
      watchlist: loadWatchlist(),
      history: loadHistory(),
      preferredServer: settings.preferredServer,
      showRatings: settings.showRatings,
    },
    null,
    2
  );
}

export function importBackupPayload(rawText: string): { ok: boolean; message: string } {
  try {
    const data = JSON.parse(rawText);
    if (!data || typeof data !== 'object') {
      return { ok: false, message: 'Backup file is not a valid JSON object.' };
    }
    if (Array.isArray(data.watchlist)) {
      const validWatchlist = data.watchlist.filter(
        (x: unknown) =>
          x &&
          typeof x === 'object' &&
          typeof (x as MediaItem).id === 'number' &&
          typeof (x as MediaItem).title === 'string'
      );
      saveWatchlist(validWatchlist);
    }
    if (Array.isArray(data.history)) {
      const validHistory = data.history.filter(
        (x: unknown) =>
          x &&
          typeof x === 'object' &&
          typeof (x as HistoryEntry).id === 'number' &&
          typeof (x as HistoryEntry).title === 'string'
      );
      saveHistory(validHistory);
    }
    if (typeof data.preferredServer === 'string') {
      savePreferredServer(data.preferredServer);
    }
    if (typeof data.showRatings === 'boolean') {
      saveShowRatings(data.showRatings);
    }
    return { ok: true, message: 'Backup restored successfully.' };
  } catch {
    return { ok: false, message: 'Could not parse backup JSON file.' };
  }
}

export function loadExtrasCache<T>(): T | null {
  try {
    const raw = localStorage.getItem(STORAGE_EXTRAS_CACHE);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.t !== 'number') return null;
    if (Date.now() - parsed.t > 7 * 864e5) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

export function saveExtrasCache(payload: Record<string, unknown>): void {
  try {
    localStorage.setItem(STORAGE_EXTRAS_CACHE, JSON.stringify({ ...payload, t: Date.now() }));
  } catch {}
}
