import { DEFAULT_AI_SETTINGS, SERVERS } from './constants';
import { detectClientDefaultSubtitleLang } from './geo';
import type { AiTranslationSettings, AppSettings, HistoryEntry, MediaItem, SubtitleLang } from './types';

export const STORAGE_SCHEME = 'cinemaniac-color-scheme';
export const STORAGE_KEY = 'cinemaniac-tmdb-key';
export const STORAGE_WATCHLIST = 'cinemaniac-watchlist-v1';
export const STORAGE_HISTORY = 'cinemaniac-history-v1';
export const STORAGE_SERVER = 'cinemaniac-preferred-server';
export const STORAGE_RATINGS = 'cinemaniac-show-ratings';
export const STORAGE_SUB_LANG = 'cinemaniac-subtitle-lang';
export const STORAGE_AI_SETTINGS = 'cinemaniac-ai-settings-v1';
const STORAGE_SUB_SYNC_PREFIX = 'cinemaniac-sub-sync-';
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

export function hasManualSubtitleLang(): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_SUB_LANG);
    return saved === 'id' || saved === 'en';
  } catch {
    return false;
  }
}

export function loadSettings(): AppSettings {
  let preferredServer = SERVERS[0].key;
  let showRatings = true;
  let subtitleLang: SubtitleLang = detectClientDefaultSubtitleLang();
  let ai: AiTranslationSettings = { ...DEFAULT_AI_SETTINGS };
  try {
    const savedServer = localStorage.getItem(STORAGE_SERVER);
    if (savedServer && SERVERS.some((s) => s.key === savedServer)) {
      preferredServer = savedServer;
    }
    const savedRatings = localStorage.getItem(STORAGE_RATINGS);
    if (savedRatings === 'false') {
      showRatings = false;
    }
    const savedSubLang = localStorage.getItem(STORAGE_SUB_LANG);
    if (savedSubLang === 'id' || savedSubLang === 'en') {
      subtitleLang = savedSubLang;
    }
    const rawAi = localStorage.getItem(STORAGE_AI_SETTINGS);
    if (rawAi) {
      const parsed = JSON.parse(rawAi) as Partial<AiTranslationSettings>;
      if (parsed && typeof parsed === 'object') {
        ai = {
          provider: parsed.provider === 'gemini' ? 'gemini' : 'groq',
          groqApiKey: typeof parsed.groqApiKey === 'string' ? parsed.groqApiKey : '',
          groqModel:
            typeof parsed.groqModel === 'string' && parsed.groqModel.trim()
              ? parsed.groqModel.trim()
              : DEFAULT_AI_SETTINGS.groqModel,
          geminiApiKey: typeof parsed.geminiApiKey === 'string' ? parsed.geminiApiKey : '',
          geminiModel:
            typeof parsed.geminiModel === 'string' && parsed.geminiModel.trim()
              ? parsed.geminiModel.trim()
              : DEFAULT_AI_SETTINGS.geminiModel,
          fallbackEnabled:
            typeof parsed.fallbackEnabled === 'boolean'
              ? parsed.fallbackEnabled
              : DEFAULT_AI_SETTINGS.fallbackEnabled,
          autoTranslate:
            typeof parsed.autoTranslate === 'boolean'
              ? parsed.autoTranslate
              : DEFAULT_AI_SETTINGS.autoTranslate,
        };
      }
    }
  } catch {}
  return { preferredServer, showRatings, subtitleLang, ai };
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

export function saveSubtitleLang(lang: SubtitleLang): void {
  try {
    localStorage.setItem(STORAGE_SUB_LANG, lang);
  } catch {}
}

export function saveAiSettings(ai: AiTranslationSettings): void {
  try {
    localStorage.setItem(STORAGE_AI_SETTINGS, JSON.stringify(ai));
  } catch {}
}

export function hasSavedAiSettings(): boolean {
  try {
    return Boolean(localStorage.getItem(STORAGE_AI_SETTINGS));
  } catch {
    return false;
  }
}

export function loadSubtitleSyncOffset(mediaKey: string): number {
  if (!mediaKey) return 0;
  try {
    const raw = localStorage.getItem(STORAGE_SUB_SYNC_PREFIX + mediaKey);
    if (!raw) return 0;
    const num = Number.parseFloat(raw);
    if (!Number.isFinite(num)) return 0;
    return Math.max(-30, Math.min(30, Number(num.toFixed(2))));
  } catch {
    return 0;
  }
}

export function saveSubtitleSyncOffset(mediaKey: string, offsetSec: number): void {
  if (!mediaKey) return;
  try {
    const clamped = Math.max(-30, Math.min(30, Number((offsetSec || 0).toFixed(2))));
    const key = STORAGE_SUB_SYNC_PREFIX + mediaKey;
    if (clamped !== 0) localStorage.setItem(key, String(clamped));
    else localStorage.removeItem(key);
  } catch {}
}

export function resetAllStorage(): void {
  try {
    localStorage.removeItem(STORAGE_WATCHLIST);
    localStorage.removeItem(STORAGE_HISTORY);
    localStorage.removeItem(STORAGE_SERVER);
    localStorage.removeItem(STORAGE_RATINGS);
    localStorage.removeItem(STORAGE_SUB_LANG);
    localStorage.removeItem(STORAGE_AI_SETTINGS);
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_EXTRAS_CACHE);
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_SUB_SYNC_PREFIX)) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));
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
      subtitleLang: settings.subtitleLang,
      aiProvider: settings.ai.provider,
      groqModel: settings.ai.groqModel,
      geminiModel: settings.ai.geminiModel,
      aiFallbackEnabled: settings.ai.fallbackEnabled,
      aiAutoTranslate: settings.ai.autoTranslate,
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
    if (data.subtitleLang === 'en' || data.subtitleLang === 'id') {
      saveSubtitleLang(data.subtitleLang);
    }
    const currentAi = loadSettings().ai;
    const nextAi: AiTranslationSettings = {
      ...currentAi,
      provider: data.aiProvider === 'gemini' ? 'gemini' : data.aiProvider === 'groq' ? 'groq' : currentAi.provider,
      groqModel: typeof data.groqModel === 'string' && data.groqModel.trim() ? data.groqModel.trim() : currentAi.groqModel,
      geminiModel: typeof data.geminiModel === 'string' && data.geminiModel.trim() ? data.geminiModel.trim() : currentAi.geminiModel,
      fallbackEnabled: typeof data.aiFallbackEnabled === 'boolean' ? data.aiFallbackEnabled : currentAi.fallbackEnabled,
      autoTranslate: typeof data.aiAutoTranslate === 'boolean' ? data.aiAutoTranslate : currentAi.autoTranslate,
    };
    saveAiSettings(nextAi);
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
