import type { APIRoute } from 'astro';
import { isAllowedSameOriginPost, testServerAiConnection } from '../../../lib/server-ai';
import type { AiProvider } from '../../../lib/types';

export const prerender = false;

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

export const POST: APIRoute = async ({ request, url }) => {
  if (!isAllowedSameOriginPost(request, url)) {
    return new Response(JSON.stringify({ ok: false, error: 'Cross-origin request blocked.' }), {
      status: 403,
      headers: JSON_HEADERS,
    });
  }

  let body: { provider?: unknown; model?: unknown; apiKey?: unknown };
  try {
    body = (await request.json()) as { provider?: unknown; model?: unknown; apiKey?: unknown };
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON request body.' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  const provider: AiProvider = body.provider === 'gemini' ? 'gemini' : 'groq';
  const model = typeof body.model === 'string' ? body.model.trim() : undefined;
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : undefined;

  try {
    const result = await testServerAiConnection({ provider, model, apiKey });
    return new Response(JSON.stringify({ ok: true, usedServerKey: result.usedServerKey }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Connection test failed.';
    const statusCode =
      message.includes('not set') || message.includes('cannot be empty') ? 400 : 502;
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: statusCode,
      headers: JSON_HEADERS,
    });
  }
};
