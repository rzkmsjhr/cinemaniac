import type { APIRoute } from 'astro';
import { probeSubtitlesOnServer } from '../../../lib/server-subtitles';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let body: { urls?: unknown };
  try {
    body = (await request.json()) as { urls?: unknown };
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON request body' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  }

  if (!Array.isArray(body.urls)) {
    return new Response(JSON.stringify({ error: 'urls array is required' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    });
  }

  const urls = body.urls.filter((item): item is string => typeof item === 'string');
  const results = await probeSubtitlesOnServer(urls);

  return new Response(JSON.stringify({ results }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
};
