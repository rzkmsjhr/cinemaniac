import type { APIRoute } from 'astro';
import {
  isAllowedSameOriginPost,
  translateChunkOnServer,
  type ServerSubtitleLine,
} from '../../../lib/server-ai';
import type { AiProvider } from '../../../lib/types';

export const prerender = false;

const MAX_BODY_BYTES = 32768;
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

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'Request payload too large.' }), {
      status: 413,
      headers: JSON_HEADERS,
    });
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Could not read request body.' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  if (Buffer.byteLength(rawText, 'utf8') > MAX_BODY_BYTES) {
    return new Response(JSON.stringify({ ok: false, error: 'Request payload too large.' }), {
      status: 413,
      headers: JSON_HEADERS,
    });
  }

  let body: {
    lines?: unknown;
    targetLanguage?: unknown;
    provider?: unknown;
    groqModel?: unknown;
    geminiModel?: unknown;
    fallbackEnabled?: unknown;
    groqApiKey?: unknown;
    geminiApiKey?: unknown;
  };
  try {
    body = JSON.parse(rawText);
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON request body.' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 60) {
    return new Response(
      JSON.stringify({ ok: false, error: 'lines must be an array of 1 to 60 subtitle lines.' }),
      { status: 400, headers: JSON_HEADERS }
    );
  }

  const lines: ServerSubtitleLine[] = [];
  for (const item of body.lines) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof (item as ServerSubtitleLine).index !== 'number' ||
      !Number.isInteger((item as ServerSubtitleLine).index) ||
      typeof (item as ServerSubtitleLine).text !== 'string'
    ) {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid subtitle line item.' }), {
        status: 400,
        headers: JSON_HEADERS,
      });
    }
    lines.push({
      index: (item as ServerSubtitleLine).index,
      text: (item as ServerSubtitleLine).text,
    });
  }

  const targetLanguage =
    typeof body.targetLanguage === 'string' && body.targetLanguage.trim()
      ? body.targetLanguage.trim().slice(0, 64)
      : 'Indonesian (Bahasa Indonesia)';

  const provider: AiProvider = body.provider === 'gemini' ? 'gemini' : 'groq';

  try {
    const translations = await translateChunkOnServer(lines, targetLanguage, {
      provider,
      groqModel: typeof body.groqModel === 'string' ? body.groqModel : undefined,
      geminiModel: typeof body.geminiModel === 'string' ? body.geminiModel : undefined,
      fallbackEnabled:
        typeof body.fallbackEnabled === 'boolean' ? body.fallbackEnabled : true,
      groqApiKey: typeof body.groqApiKey === 'string' ? body.groqApiKey : undefined,
      geminiApiKey: typeof body.geminiApiKey === 'string' ? body.geminiApiKey : undefined,
    });

    return new Response(JSON.stringify({ ok: true, translations }), {
      status: 200,
      headers: JSON_HEADERS,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Translation failed.';
    const statusCode = message.includes('not set') ? 400 : 502;
    return new Response(JSON.stringify({ ok: false, error: message }), {
      status: statusCode,
      headers: JSON_HEADERS,
    });
  }
};
