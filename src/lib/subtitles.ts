import type { OnlineSubtitleTrack, SubtitleCue, SubtitleLang } from './types';

const TIMESTAMP_LINE_RE =
  /^(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/;

function parseTimestamp(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':');
  if (parts.length === 2) {
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs)) return null;
    return mins * 60 + secs;
  }
  if (parts.length === 3) {
    const hrs = Number(parts[0]);
    const mins = Number(parts[1]);
    const secs = Number(parts[2]);
    if (!Number.isFinite(hrs) || !Number.isFinite(mins) || !Number.isFinite(secs)) return null;
    return hrs * 3600 + mins * 60 + secs;
  }
  return null;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1))
    .join('\n')
    .trim();
}

/**
 * Parses SRT or WebVTT subtitle text into sorted plain-text cues.
 */
export function parseSubtitleText(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trimEnd());
    if (!lines.length) continue;

    const firstTrim = lines[0].trim();
    if (
      firstTrim.startsWith('WEBVTT') ||
      firstTrim.startsWith('NOTE') ||
      firstTrim.startsWith('STYLE') ||
      firstTrim.startsWith('REGION')
    ) {
      continue;
    }

    const timingIdx = lines.findIndex((line) => TIMESTAMP_LINE_RE.test(line.trim()));
    if (timingIdx === -1) continue;

    const timingLine = lines[timingIdx].trim();
    const arrowParts = timingLine.split('-->');
    if (arrowParts.length < 2) continue;

    const startStr = arrowParts[0].trim();
    // Ignore VTT cue settings (e.g. align:start position:0%) after the end timestamp.
    const endStr = arrowParts[1].trim().split(/\s+/)[0];
    const start = parseTimestamp(startStr);
    const end = parseTimestamp(endStr);
    if (start === null || end === null || end <= start) continue;

    const text = cleanCueText(lines.slice(timingIdx + 1).join('\n'));
    if (!text) continue;

    cues.push({ start, end, text });
  }

  cues.sort((a, b) => a.start - b.start);
  return cues;
}

function mapStremioLang(lang: string): SubtitleLang | 'other' {
  const l = lang.trim().toLowerCase();
  if (l === 'eng' || l === 'en') return 'en';
  if (l === 'ind' || l === 'id') return 'id';
  return 'other';
}

function formatTrackLabel(langCode: SubtitleLang, rawName: string, index: number): string {
  const tag = langCode === 'id' ? 'ID' : 'EN';
  const cleanName = rawName.replace(/\.(srt|vtt)$/i, '').trim() || `Subtitle ${index + 1}`;
  const trimmed = cleanName.length > 46 ? `${cleanName.slice(0, 43)}...` : cleanName;
  return `[${tag}] ${trimmed}`;
}

/**
 * Formats seconds cleanly as H:MM:SS (or M:SS when under an hour).
 */
export function formatDurationShort(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Computes effective subtitle span from sorted cues, ignoring stray trailing watermark cues
 * that jump more than 10 minutes past preceding dialogue.
 */
export function getSubtitleDurationSec(cues: SubtitleCue[]): number {
  if (!cues.length) return 0;
  let idx = cues.length - 1;
  let steps = 0;
  while (idx >= 1 && steps < 2 && cues[idx].start - cues[idx - 1].end > 600) {
    idx -= 1;
    steps += 1;
  }
  return cues[idx].end;
}

/**
 * Inserts detected subtitle length into the track dropdown prefix so it stays visible.
 */
export function formatTrackOptionLabel(track: OnlineSubtitleTrack): string {
  if (!track.durationSec || track.durationSec <= 0) return track.label;
  const dur = formatDurationShort(track.durationSec);
  return track.label.replace(/^\[(EN|ID)\]/, `[$1 ${dur}]`);
}

/**
 * Searches Stremio OpenSubtitles v3 for English and Indonesian subtitle tracks.
 */
export async function searchOnlineSubtitles(
  imdbId: string,
  mediaType: 'movie' | 'tv',
  season = 1,
  episode = 1
): Promise<OnlineSubtitleTrack[]> {
  const cleanImdb = imdbId.trim();
  if (!cleanImdb) return [];

  const endpoint =
    mediaType === 'tv'
      ? `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(cleanImdb)}:${season}:${episode}.json`
      : `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(cleanImdb)}.json`;

  const res = await fetch(endpoint);
  if (!res.ok) {
    throw new Error(`Subtitle search responded with HTTP ${res.status}`);
  }

  const data = (await res.json()) as {
    subtitles?: Array<{
      id?: string | number;
      url?: string;
      lang?: string;
      subtitleFileName?: string;
      movieReleaseName?: string;
      fpsMilli?: number;
    }>;
  };

  const rawList = Array.isArray(data.subtitles) ? data.subtitles : [];
  const seenUrls = new Set<string>();
  const counts: Record<SubtitleLang, number> = { en: 0, id: 0 };
  const tracks: OnlineSubtitleTrack[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (!entry || typeof entry.url !== 'string' || !entry.url.trim()) continue;
    const langCode = mapStremioLang(String(entry.lang || ''));
    if (langCode === 'other') continue;
    if (seenUrls.has(entry.url) || counts[langCode] >= 12) continue;

    seenUrls.add(entry.url);
    counts[langCode] += 1;
    const displayName = String(entry.movieReleaseName || entry.subtitleFileName || '');
    const rawName = [entry.movieReleaseName, entry.subtitleFileName].filter(Boolean).join(' ');
    const cached = subtitleCueCache.get(entry.url);
    tracks.push({
      id: String(entry.id || `${langCode}-${i}`),
      lang: String(entry.lang || langCode),
      langCode,
      label: formatTrackLabel(langCode, displayName, counts[langCode] - 1),
      rawName,
      url: entry.url,
      fpsMilli: typeof entry.fpsMilli === 'number' && entry.fpsMilli > 0 ? entry.fpsMilli : undefined,
      durationSec: cached ? getSubtitleDurationSec(cached) : undefined,
      cueCount: cached ? cached.length : undefined,
    });
  }

  return tracks;
}

const subtitleCueCache = new Map<string, SubtitleCue[]>();

function cacheSubtitleCues(url: string, cues: SubtitleCue[]): void {
  if (!cues.length) return;
  if (subtitleCueCache.has(url)) {
    subtitleCueCache.delete(url);
  }
  subtitleCueCache.set(url, cues);
  if (subtitleCueCache.size > 60) {
    const oldestKey = subtitleCueCache.keys().next().value;
    if (oldestKey) subtitleCueCache.delete(oldestKey);
  }
}

export function isAllowedSubtitleUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    return u.hostname === 'subs5.strem.io' || u.hostname.endsWith('.strem.io');
  } catch {
    return false;
  }
}

/**
 * Downloads and parses a remote subtitle file into cues (with in-memory caching).
 */
export async function fetchSubtitleTrack(url: string, signal?: AbortSignal): Promise<SubtitleCue[]> {
  const cached = subtitleCueCache.get(url);
  if (cached) return cached;

  let res: Response;
  if (typeof window !== 'undefined' && isAllowedSubtitleUrl(url)) {
    const proxyRes = await fetch(`/api/subtitles/fetch?url=${encodeURIComponent(url)}`, {
      signal,
    });
    if (proxyRes.status !== 404) {
      if (!proxyRes.ok) {
        throw new Error(`Failed to fetch subtitle file (HTTP ${proxyRes.status})`);
      }
      const text = await proxyRes.text();
      const cues = parseSubtitleText(text);
      cacheSubtitleCues(url, cues);
      return cues;
    }
  }

  res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Failed to fetch subtitle file (HTTP ${res.status})`);
  }
  const text = await res.text();
  const cues = parseSubtitleText(text);
  cacheSubtitleCues(url, cues);
  return cues;
}

function createProbeSignal(parent?: AbortSignal, timeoutMs = 5000): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const ctrl = new AbortController();
  const timer = globalThis.setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  if (parent) {
    if (parent.aborted) ctrl.abort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      parent?.removeEventListener('abort', onParentAbort);
    },
  };
}

/**
 * Measures cue counts and durations of candidate subtitle files via the server batch probe
 * (or bounded client fetches when running without the Node server).
 */
export async function probeSubtitleTracks(
  tracks: OnlineSubtitleTrack[],
  signal?: AbortSignal,
  concurrency = 2
): Promise<void> {
  const queue = tracks.filter(
    (t) => t.durationSec === undefined || t.cueCount === undefined
  );
  if (!queue.length || signal?.aborted) return;

  let remaining = queue;
  if (typeof window !== 'undefined') {
    const stremioQueue = queue.filter((t) => isAllowedSubtitleUrl(t.url));
    if (stremioQueue.length) {
      try {
        const res = await fetch('/api/subtitles/probe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: stremioQueue.map((t) => t.url) }),
          signal,
        });
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Record<string, { durationSec: number; cueCount: number } | null>;
          };
          const map = data.results || {};
          for (const track of stremioQueue) {
            const info = map[track.url];
            if (info) {
              track.durationSec = info.durationSec;
              track.cueCount = info.cueCount;
            }
          }
          remaining = queue.filter((t) => !isAllowedSubtitleUrl(t.url));
        } else if (res.status !== 404) {
          return;
        }
      } catch {
        return;
      }
    }
  }

  if (!remaining.length || signal?.aborted) return;

  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), remaining.length);

  const runWorker = async (): Promise<void> => {
    while (!signal?.aborted) {
      const idx = cursor++;
      if (idx >= remaining.length) return;
      const track = remaining[idx];
      const probe = createProbeSignal(signal, 5000);
      try {
        const cues = await fetchSubtitleTrack(track.url, probe.signal);
        track.cueCount = cues.length;
        track.durationSec = getSubtitleDurationSec(cues);
      } catch {
        if (signal?.aborted) return;
      } finally {
        probe.cleanup();
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
}

export interface SubtitleRankingContext {
  preferredLang: SubtitleLang;
  videoDurationSec: number | null;
  durationSource: 'stream' | 'tmdb' | 'none';
  tmdbRuntimeSec: number | null;
  mediaType: 'movie' | 'tv';
}

const LOW_QUALITY_RELEASE_RE =
  /\b(cam|hdcam|ts|hdts|telesync|tc|telecine|workprint|wp|scr|dvdscr|r5|sample|trailer)\b/i;
const CLEAN_RELEASE_RE =
  /\b(web[-.\s]?dl|webrip|web|blu[-.\s]?ray|bluray|bdrip|brrip|remux|amzn|nf|netflix|dsnp|atvp|hmax|imax|hdtv)\b/i;

/**
 * Scores a candidate track by duration alignment against the video, framerate,
 * release tag quality, and cue-count sanity.
 */
export function scoreSubtitleTrack(track: OnlineSubtitleTrack, ctx: SubtitleRankingContext): number {
  if (track.cueCount === 0) return -1000;

  let score = 0;

  if (/\bforced\b/i.test(track.rawName)) {
    score -= 60;
  }

  if (track.cueCount !== undefined) {
    const minCues = ctx.mediaType === 'tv' ? 10 : 30;
    const goodCues = ctx.mediaType === 'tv' ? 80 : 200;
    if (track.cueCount < minCues) {
      score -= 70;
    } else if (track.cueCount >= goodCues) {
      score += 10;
    }
  }

  const streamLooksCut =
    ctx.durationSource === 'stream' &&
    !!ctx.tmdbRuntimeSec &&
    ctx.tmdbRuntimeSec > 300 &&
    !!ctx.videoDurationSec &&
    ctx.videoDurationSec < ctx.tmdbRuntimeSec * 0.9;

  const streamLooksPal =
    ctx.durationSource === 'stream' &&
    !!ctx.tmdbRuntimeSec &&
    ctx.tmdbRuntimeSec > 600 &&
    !!ctx.videoDurationSec &&
    ctx.videoDurationSec / ctx.tmdbRuntimeSec >= 0.945 &&
    ctx.videoDurationSec / ctx.tmdbRuntimeSec <= 0.968;

  if (
    ctx.videoDurationSec &&
    ctx.videoDurationSec > 300 &&
    track.durationSec &&
    track.durationSec > 0
  ) {
    const gapSec = ctx.videoDurationSec - track.durationSec;
    const gapRatio = gapSec / ctx.videoDurationSec;
    const maxIdealGap =
      ctx.mediaType === 'tv'
        ? Math.min(240, ctx.videoDurationSec * 0.12)
        : Math.min(720, ctx.videoDurationSec * 0.11);
    const minIdealGap = ctx.mediaType === 'tv' ? 10 : 60;

    if (gapSec >= minIdealGap && gapSec <= maxIdealGap) {
      const targetRatio = ctx.mediaType === 'tv' ? 0.03 : 0.045;
      score += 55 + Math.round(15 * Math.max(0, 1 - Math.abs(gapRatio - targetRatio) / 0.06));
    } else if (gapSec >= -20 && gapSec < minIdealGap) {
      score += 58;
    } else if (gapSec >= -90 && gapSec < -20) {
      score += ctx.durationSource === 'tmdb' ? 35 : -45;
    } else if (gapSec < -90) {
      score -= Math.min(150, 90 + Math.round(Math.abs(gapSec) / 20));
    } else {
      if (gapRatio <= 0.2) {
        score += Math.round(15 - ((gapRatio - 0.11) / 0.09) * 55);
      } else {
        score -= Math.min(150, 80 + Math.round((gapRatio - 0.2) * 180));
      }
    }
  }

  if (LOW_QUALITY_RELEASE_RE.test(track.rawName)) {
    score += streamLooksCut ? 12 : -40;
  } else if (CLEAN_RELEASE_RE.test(track.rawName)) {
    score += 22;
  }

  if (track.fpsMilli) {
    if (track.fpsMilli >= 23900 && track.fpsMilli <= 24050) {
      score += streamLooksPal ? -10 : 18;
    } else if (track.fpsMilli >= 24950 && track.fpsMilli <= 25050) {
      score += streamLooksPal ? 18 : -18;
    } else if (track.fpsMilli > 35000) {
      score -= 25;
    }
  }

  return score;
}

/**
 * Returns subtitle tracks ordered by validity, preferred language, and match score.
 */
export function rankSubtitleTracks(
  tracks: OnlineSubtitleTrack[],
  ctx: SubtitleRankingContext
): OnlineSubtitleTrack[] {
  const scores = new Map<OnlineSubtitleTrack, number>();
  for (const t of tracks) {
    scores.set(t, scoreSubtitleTrack(t, ctx));
  }

  const langGroup = (t: OnlineSubtitleTrack): number => {
    if (t.langCode === ctx.preferredLang) return 0;
    if (t.langCode === 'en') return 1;
    return 2;
  };

  return [...tracks].sort((a, b) => {
    const aEmpty = a.cueCount === 0 ? 1 : 0;
    const bEmpty = b.cueCount === 0 ? 1 : 0;
    if (aEmpty !== bEmpty) return aEmpty - bEmpty;

    const aLang = langGroup(a);
    const bLang = langGroup(b);
    if (aLang !== bLang) return aLang - bLang;

    return (scores.get(b) || 0) - (scores.get(a) || 0);
  });
}

/**
 * Selects the highest-ranked valid track for the preferred language or English fallback.
 */
export function pickBestSubtitleTrack(
  ranked: OnlineSubtitleTrack[],
  preferredLang: SubtitleLang
): OnlineSubtitleTrack | null {
  const valid = ranked.filter((t) => t.cueCount !== 0);
  return (
    valid.find((t) => t.langCode === preferredLang) ||
    valid.find((t) => t.langCode === 'en') ||
    valid[0] ||
    ranked[0] ||
    null
  );
}

export interface ActiveSubtitleState {
  text: string;
  nextChangeSec: number | null;
}

/**
 * Computes active subtitle text and the next boundary timestamp (start or end) in O(log N) time
 * via binary search. Matches mysongs: effectiveTime = videoTimeSec + offsetSec.
 */
export function findActiveSubtitleState(
  cues: SubtitleCue[],
  videoTimeSec: number,
  offsetSec: number
): ActiveSubtitleState {
  if (!cues.length || !Number.isFinite(videoTimeSec)) {
    return { text: '', nextChangeSec: null };
  }
  const effectiveTime = videoTimeSec + (offsetSec || 0);
  if (effectiveTime < 0) {
    return { text: '', nextChangeSec: cues[0].start };
  }

  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= effectiveTime) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const activeIndices: number[] = [];
  let earliestEnd = Infinity;
  const minScan = Math.max(0, lo - 24);
  for (let i = lo - 1; i >= minScan; i--) {
    const cue = cues[i];
    if (effectiveTime <= cue.end) {
      activeIndices.push(i);
      if (cue.end < earliestEnd) earliestEnd = cue.end;
    } else if (effectiveTime - cue.start > 120) {
      break;
    }
  }

  activeIndices.reverse();
  const text = activeIndices.map((idx) => cues[idx].text).join('\n');
  const nextStart = lo < cues.length ? cues[lo].start : Infinity;
  const next = Math.min(earliestEnd, nextStart);

  return {
    text,
    nextChangeSec: Number.isFinite(next) ? next : null,
  };
}

/**
 * Returns the active subtitle text at the given video time and sync offset.
 * Matches mysongs: effectiveTime = videoTimeSec + offsetSec
 * (negative delays subtitles, positive advances them).
 */
export function findActiveSubtitleText(
  cues: SubtitleCue[],
  videoTimeSec: number,
  offsetSec: number
): string {
  return findActiveSubtitleState(cues, videoTimeSec, offsetSec).text;
}

/**
 * Formats a sync offset in seconds (e.g. "0.00s", "+0.25s", "-0.50s").
 */
export function formatOffsetLabel(offsetSec: number): string {
  const val = Number((offsetSec || 0).toFixed(2));
  if (Object.is(val, -0) || val === 0) return '0.00s';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}s`;
}
