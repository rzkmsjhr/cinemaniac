import type { APIRoute } from 'astro';
import { getServerAiStatus } from '../../../lib/server-ai';

export const prerender = false;

export const GET: APIRoute = async () => {
  return new Response(JSON.stringify(getServerAiStatus()), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
};
