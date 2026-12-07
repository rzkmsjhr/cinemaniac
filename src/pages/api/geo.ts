import type { APIRoute } from 'astro';
import type { SubtitleLang } from '../../lib/types';

export const prerender = false;

interface CachedGeo {
  countryCode: string;
  ts: number;
}

const IP_GEO_CACHE = new Map<string, CachedGeo>();
const IP_GEO_CACHE_MAX = 2000;
const IP_GEO_TTL_MS = 24 * 60 * 60 * 1000;

function jsonResponse(payload: {
  detected: boolean;
  countryCode: string | null;
  defaultLang: SubtitleLang;
  source: string;
}): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function normalizeIp(raw = ''): string {
  let ip = String(raw || '').trim();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) {
    ip = ip.split(':')[0];
  }
  return ip;
}

function isPrivateOrLoopbackIp(ip = ''): boolean {
  if (!ip) return true;
  const clean = normalizeIp(ip).toLowerCase();
  if (
    clean === '::1' ||
    clean === 'localhost' ||
    clean.startsWith('127.') ||
    clean.startsWith('10.') ||
    clean.startsWith('192.168.') ||
    clean.startsWith('169.254.') ||
    clean.startsWith('0.') ||
    clean.startsWith('fc') ||
    clean.startsWith('fd') ||
    clean.startsWith('fe80:')
  ) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(clean);
  if (m172) {
    const oct = Number.parseInt(m172[1], 10);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

function extractVisitorIp(headers: Headers): string {
  const xff = headers.get('x-forwarded-for') || '';
  if (xff) {
    const candidates = xff.split(',').map((s) => normalizeIp(s)).filter(Boolean);
    const firstPublic = candidates.find((ip) => !isPrivateOrLoopbackIp(ip));
    if (firstPublic) return firstPublic;
  }
  const realIp = normalizeIp(headers.get('cf-connecting-ip') || headers.get('x-real-ip') || '');
  if (realIp && !isPrivateOrLoopbackIp(realIp)) return realIp;
  return '';
}

function getCachedGeo(ip: string): string | null {
  const entry = IP_GEO_CACHE.get(ip);
  if (!entry) return null;
  if (Date.now() - entry.ts > IP_GEO_TTL_MS) {
    IP_GEO_CACHE.delete(ip);
    return null;
  }
  return entry.countryCode;
}

function setCachedGeo(ip: string, countryCode: string): void {
  if (IP_GEO_CACHE.has(ip)) IP_GEO_CACHE.delete(ip);
  IP_GEO_CACHE.set(ip, { countryCode, ts: Date.now() });
  if (IP_GEO_CACHE.size > IP_GEO_CACHE_MAX) {
    const oldest = IP_GEO_CACHE.keys().next().value;
    if (oldest !== undefined) IP_GEO_CACHE.delete(oldest);
  }
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 2500): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function lookupIpCountry(ip: string): Promise<string | null> {
  const cached = getCachedGeo(ip);
  if (cached) return cached;

  const ipwho = await fetchJsonWithTimeout(`https://ipwho.is/${encodeURIComponent(ip)}`, 2500);
  if (ipwho && ipwho.success && typeof ipwho.country_code === 'string') {
    const code = ipwho.country_code.trim().toLowerCase();
    if (/^[a-z]{2}$/.test(code)) {
      setCachedGeo(ip, code);
      return code;
    }
  }

  const ipApi = await fetchJsonWithTimeout(
    `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode`,
    2500
  );
  if (ipApi && ipApi.status === 'success' && typeof ipApi.countryCode === 'string') {
    const code = ipApi.countryCode.trim().toLowerCase();
    if (/^[a-z]{2}$/.test(code)) {
      setCachedGeo(ip, code);
      return code;
    }
  }

  return null;
}

function isIndonesianAcceptLanguage(headerVal: string): boolean {
  const primary = headerVal.split(',')[0]?.split(';')[0]?.trim().toLowerCase() || '';
  if (!primary) return false;
  return primary === 'id' || primary.startsWith('id-') || primary.endsWith('-id');
}

export const GET: APIRoute = async ({ request }) => {
  const headers = request.headers;
  const headerCountry = (
    headers.get('cf-ipcountry') ||
    headers.get('x-vercel-ip-country') ||
    headers.get('x-country-code') ||
    headers.get('x-geo-country') ||
    ''
  )
    .trim()
    .toLowerCase();

  if (/^[a-z]{2}$/.test(headerCountry) && headerCountry !== 'xx' && headerCountry !== 't1') {
    return jsonResponse({
      detected: true,
      countryCode: headerCountry,
      defaultLang: headerCountry === 'id' ? 'id' : 'en',
      source: 'header',
    });
  }

  const ip = extractVisitorIp(headers);
  if (ip) {
    const ipCountry = await lookupIpCountry(ip);
    if (ipCountry) {
      return jsonResponse({
        detected: true,
        countryCode: ipCountry,
        defaultLang: ipCountry === 'id' ? 'id' : 'en',
        source: 'ip',
      });
    }
  }

  const acceptLang = headers.get('accept-language') || '';
  if (isIndonesianAcceptLanguage(acceptLang)) {
    return jsonResponse({
      detected: false,
      countryCode: null,
      defaultLang: 'id',
      source: 'accept-language',
    });
  }

  return jsonResponse({
    detected: false,
    countryCode: null,
    defaultLang: 'en',
    source: 'none',
  });
};
