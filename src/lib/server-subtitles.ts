import { getSubtitleDurationSec, isAllowedSubtitleUrl, parseSubtitleText } from './subtitles';

export { isAllowedSubtitleUrl };

interface CachedSubtitleEntry {
  text: string;
  durationSec: number;
  cueCount: number;
  cachedAt: number;
}

const MAX_CACHE_ENTRIES = 150;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const serverSubtitleCache = new Map<string, CachedSubtitleEntry>();
const inFlightFetches = new Map<string, Promise<CachedSubtitleEntry>>();

function getFreshCachedEntry(url: string): CachedSubtitleEntry | null {
  const entry = serverSubtitleCache.get(url);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > CACHE_TTL_MS) {
    serverSubtitleCache.delete(url);
    return null;
  }
  return entry;
}

function setCachedEntry(url: string, entry: CachedSubtitleEntry): void {
  if (serverSubtitleCache.has(url)) {
    serverSubtitleCache.delete(url);
  }
  serverSubtitleCache.set(url, entry);
  if (serverSubtitleCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = serverSubtitleCache.keys().next().value;
    if (oldestKey) serverSubtitleCache.delete(oldestKey);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchUpstreamOnce(url: string, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAndCacheSubtitleOnServer(
  url: string,
  timeoutMs = 6000
): Promise<CachedSubtitleEntry> {
  if (!isAllowedSubtitleUrl(url)) {
    throw new Error('Subtitle URL is not on an allowed host');
  }

  const cached = getFreshCachedEntry(url);
  if (cached) return cached;

  const existing = inFlightFetches.get(url);
  if (existing) return existing;

  const promise = (async (): Promise<CachedSubtitleEntry> => {
    let res = await fetchUpstreamOnce(url, timeoutMs);
    if (res.status === 429) {
      await delay(400);
      res = await fetchUpstreamOnce(url, timeoutMs);
    }
    if (!res.ok) {
      throw new Error(`Upstream responded with HTTP ${res.status}`);
    }
    const text = await res.text();
    const cues = parseSubtitleText(text);
    const entry: CachedSubtitleEntry = {
      text,
      durationSec: getSubtitleDurationSec(cues),
      cueCount: cues.length,
      cachedAt: Date.now(),
    };
    setCachedEntry(url, entry);
    return entry;
  })();

  inFlightFetches.set(url, promise);
  try {
    return await promise;
  } finally {
    inFlightFetches.delete(url);
  }
}

export async function probeSubtitlesOnServer(
  rawUrls: string[]
): Promise<Record<string, { durationSec: number; cueCount: number } | null>> {
  const uniqueUrls: string[] = [];
  const seen = new Set<string>();
  for (const item of rawUrls) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed) || !isAllowedSubtitleUrl(trimmed)) continue;
    seen.add(trimmed);
    uniqueUrls.push(trimmed);
    if (uniqueUrls.length >= 10) break;
  }

  const results: Record<string, { durationSec: number; cueCount: number } | null> = {};
  if (!uniqueUrls.length) return results;

  const concurrency = 2;
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      const idx = cursor++;
      if (idx >= uniqueUrls.length) return;
      const url = uniqueUrls[idx];
      const alreadyCached = getFreshCachedEntry(url);
      if (!alreadyCached && idx >= concurrency) {
        await delay(120);
      }
      try {
        const entry = await fetchAndCacheSubtitleOnServer(url);
        results[url] = {
          durationSec: entry.durationSec,
          cueCount: entry.cueCount,
        };
      } catch {
        results[url] = null;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, uniqueUrls.length) }, () => runWorker())
  );

  return results;
}
