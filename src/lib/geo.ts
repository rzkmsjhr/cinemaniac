import type { SubtitleLang } from './types';

export interface VisitorGeoResult {
  detected: boolean;
  countryCode: string | null;
  defaultLang: SubtitleLang;
  source: string;
}

const GEO_CACHE_KEY = 'cinemaniac-geo-v1';
const GEO_CACHE_TTL_MS = 60 * 60 * 1000;

export const INDONESIA_TIMEZONES = new Set([
  'Asia/Jakarta',
  'Asia/Pontianak',
  'Asia/Makassar',
  'Asia/Jayapura',
]);

function isIndonesianLocaleTag(rawTag: string): boolean {
  const tag = rawTag.trim().toLowerCase();
  if (!tag) return false;
  return tag === 'id' || tag.startsWith('id-') || tag.endsWith('-id');
}

export function detectClientDefaultSubtitleLang(): SubtitleLang {
  if (typeof window === 'undefined') return 'en';

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && INDONESIA_TIMEZONES.has(tz)) {
      return 'id';
    }
  } catch {}

  try {
    const rawList =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : [];
    for (const tag of rawList.slice(0, 3)) {
      if (typeof tag === 'string' && isIndonesianLocaleTag(tag)) {
        return 'id';
      }
    }
  } catch {}

  return 'en';
}

export async function fetchServerGeoDefaultLang(): Promise<VisitorGeoResult | null> {
  if (typeof window === 'undefined') return null;

  try {
    const cachedRaw = sessionStorage.getItem(GEO_CACHE_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw) as Partial<VisitorGeoResult> & { ts?: number };
      if (
        cached &&
        typeof cached.ts === 'number' &&
        Date.now() - cached.ts < GEO_CACHE_TTL_MS &&
        (cached.defaultLang === 'id' || cached.defaultLang === 'en')
      ) {
        return {
          detected: Boolean(cached.detected),
          countryCode: typeof cached.countryCode === 'string' ? cached.countryCode : null,
          defaultLang: cached.defaultLang,
          source: typeof cached.source === 'string' ? cached.source : 'cache',
        };
      }
    }
  } catch {}

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);

  try {
    const res = await fetch('/api/geo', {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;

    const data = (await res.json()) as Partial<VisitorGeoResult>;
    if (!data || (data.defaultLang !== 'id' && data.defaultLang !== 'en')) {
      return null;
    }

    const normalized: VisitorGeoResult = {
      detected: Boolean(data.detected),
      countryCode: typeof data.countryCode === 'string' ? data.countryCode : null,
      defaultLang: data.defaultLang,
      source: typeof data.source === 'string' ? data.source : 'api',
    };

    try {
      sessionStorage.setItem(GEO_CACHE_KEY, JSON.stringify({ ...normalized, ts: Date.now() }));
    } catch {}

    return normalized;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
