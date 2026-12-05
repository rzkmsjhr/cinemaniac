import type { APIRoute } from 'astro';
import {
  fetchAndCacheSubtitleOnServer,
  isAllowedSubtitleUrl,
} from '../../../lib/server-subtitles';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
  const url = new URL(request.url).searchParams.get('url') || '';
  if (!isAllowedSubtitleUrl(url)) {
    return new Response(JSON.stringify({ error: 'Invalid subtitle URL' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    const entry = await fetchAndCacheSubtitleOnServer(url);
    return new Response(entry.text, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Subtitle fetch failed';
    return new Response(JSON.stringify({ error: msg }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  }
};
