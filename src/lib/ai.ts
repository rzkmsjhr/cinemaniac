import { GEMINI_MODELS, GROQ_MODELS } from './constants';
import type { AiProvider, AiTranslationSettings, SubtitleCue } from './types';

const PER_MODEL_TIMEOUT_MS = 15000;
const SERVER_REQUEST_TIMEOUT_MS = 30000;
const CHUNK_SIZE = 35;

export interface ServerAiStatus {
  available: boolean;
  groqConfigured: boolean;
  geminiConfigured: boolean;
  defaultProvider?: AiProvider;
  defaultGroqModel?: string;
  defaultGeminiModel?: string;
}

export async function fetchServerAiStatus(): Promise<ServerAiStatus> {
  try {
    const res = await fetch('/api/ai/status', { cache: 'no-store' });
    if (!res.ok) {
      return { available: false, groqConfigured: false, geminiConfigured: false };
    }
    const data = (await res.json()) as Partial<ServerAiStatus>;
    return {
      available: true,
      groqConfigured: Boolean(data.groqConfigured),
      geminiConfigured: Boolean(data.geminiConfigured),
      defaultProvider: data.defaultProvider === 'gemini' ? 'gemini' : 'groq',
      defaultGroqModel: typeof data.defaultGroqModel === 'string' ? data.defaultGroqModel : undefined,
      defaultGeminiModel:
        typeof data.defaultGeminiModel === 'string' ? data.defaultGeminiModel : undefined,
    };
  } catch {
    return { available: false, groqConfigured: false, geminiConfigured: false };
  }
}

export function hasAnyAiKey(ai: AiTranslationSettings, serverStatus?: ServerAiStatus): boolean {
  return Boolean(
    ai.groqApiKey.trim() ||
      ai.geminiApiKey.trim() ||
      serverStatus?.groqConfigured ||
      serverStatus?.geminiConfigured
  );
}

export function groqCandidates(primary: string): string[] {
  const out: string[] = [];
  const trimmed = primary.trim();
  if (trimmed) out.push(trimmed);
  for (const m of GROQ_MODELS) {
    if (!out.includes(m.id)) out.push(m.id);
  }
  return out;
}

export function geminiCandidates(primary: string): string[] {
  const deprecated = new Set([
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-2.5-flash',
    'gemini-2.0-flash',
  ]);
  const out: string[] = [];
  const trimmed = primary.trim();
  if (trimmed && !deprecated.has(trimmed)) out.push(trimmed);
  for (const m of GEMINI_MODELS) {
    if (!out.includes(m.id)) out.push(m.id);
  }
  return out;
}

function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

function parseProviderError(raw: string, providerLabel: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    const msg = parsed?.error?.message;
    if (msg) {
      if (msg.includes('high demand') || msg.includes('503') || msg.includes('UNAVAILABLE')) {
        return `${providerLabel} is temporarily experiencing high demand. Try again shortly or switch models.`;
      }
      return `${providerLabel} error: ${msg}`;
    }
  } catch {}
  return `${providerLabel} request failed.`;
}

async function callGroq(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
  signal?: AbortSignal
): Promise<string> {
  const url = 'https://api.groq.com/openai/v1/chat/completions';
  const candidates = groqCandidates(model);
  let lastErr = '';

  for (let i = 0; i < candidates.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const candidate = candidates[i];
    const body: Record<string, unknown> = {
      model: candidate,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
      max_tokens: maxTokens,
    };
    if (candidate.includes('gpt-oss')) {
      body.reasoning_effort = 'low';
    }

    let res: Response;
    try {
      res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
        },
        PER_MODEL_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = `Network or timeout error calling Groq (${candidate}).`;
      continue;
    }

    if (res.ok) {
      const jsonVal = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = stripThinking(jsonVal?.choices?.[0]?.message?.content || '');
      if (content) return content;
      lastErr = `Groq (${candidate}) returned an empty response.`;
      continue;
    }

    const errText = await res.text().catch(() => '');
    const parsed = parseProviderError(errText, 'Groq');
    if (res.status === 401 || res.status === 403) {
      throw new Error(parsed);
    }
    lastErr = parsed;
    if (i + 1 < candidates.length) {
      await sleep(80, signal);
    }
  }

  throw new Error(lastErr || 'Groq request failed across all fallback models.');
}

async function callGemini(
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number,
  signal?: AbortSignal
): Promise<string> {
  const candidates = geminiCandidates(model);
  let lastErr = '';

  for (let i = 0; i < candidates.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const candidate = candidates[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      candidate
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const genCfg: Record<string, unknown> = {
      temperature: 0.2,
      maxOutputTokens: maxTokens,
    };
    if (candidate.startsWith('gemini-3-flash')) {
      genCfg.thinkingConfig = { thinkingLevel: 'minimal' };
    }

    let res: Response;
    try {
      res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: genCfg,
          }),
        },
        PER_MODEL_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      lastErr = `Network or timeout error calling Gemini (${candidate}).`;
      continue;
    }

    if (res.ok) {
      const jsonVal = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const parts = jsonVal?.candidates?.[0]?.content?.parts || [];
      const combined = stripThinking(parts.map((p) => p.text || '').join(''));
      if (combined) return combined;
      lastErr = `Gemini (${candidate}) returned an empty response.`;
      continue;
    }

    const errText = await res.text().catch(() => '');
    const parsed = parseProviderError(errText, 'Gemini');
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(parsed);
    }
    lastErr = parsed;
    if (i + 1 < candidates.length) {
      await sleep(80, signal);
    }
  }

  throw new Error(lastErr || 'Gemini request failed across all fallback models.');
}

async function runWithFailover(
  ai: AiTranslationSettings,
  systemPrompt: string,
  userContent: string,
  maxTokens: number,
  signal?: AbortSignal
): Promise<string> {
  const groqKey = ai.groqApiKey.trim();
  const geminiKey = ai.geminiApiKey.trim();
  const fullGeminiPrompt = `${systemPrompt}\n\n${userContent}`;

  if (ai.provider === 'gemini') {
    if (!geminiKey) {
      if (ai.fallbackEnabled && groqKey) {
        return callGroq(groqKey, ai.groqModel, systemPrompt, userContent, maxTokens, signal);
      }
      throw new Error('Gemini API key is missing. Add it in .env or Settings to translate.');
    }
    try {
      return await callGemini(geminiKey, ai.geminiModel, fullGeminiPrompt, maxTokens, signal);
    } catch (primaryErr) {
      if (signal?.aborted) throw primaryErr;
      if (ai.fallbackEnabled && groqKey) {
        return callGroq(groqKey, ai.groqModel, systemPrompt, userContent, maxTokens, signal);
      }
      throw primaryErr;
    }
  }

  if (!groqKey) {
    if (ai.fallbackEnabled && geminiKey) {
      return callGemini(geminiKey, ai.geminiModel, fullGeminiPrompt, maxTokens, signal);
    }
    throw new Error('Groq API key is missing. Add it in .env or Settings to translate.');
  }

  try {
    return await callGroq(groqKey, ai.groqModel, systemPrompt, userContent, maxTokens, signal);
  } catch (primaryErr) {
    if (signal?.aborted) throw primaryErr;
    if (ai.fallbackEnabled && geminiKey) {
      return callGemini(geminiKey, ai.geminiModel, fullGeminiPrompt, maxTokens, signal);
    }
    throw primaryErr;
  }
}

/**
 * Tests connectivity and credentials for the selected AI provider, preferring
 * the server `.env` proxy endpoint when available.
 */
export async function testAiConnection(
  provider: AiProvider,
  apiKey: string,
  model: string,
  serverAvailable = true
): Promise<{ usedServerKey: boolean }> {
  const trimmed = apiKey.trim();

  if (serverAvailable) {
    const res = await fetchWithTimeout(
      '/api/ai/test',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          model,
          ...(trimmed ? { apiKey: trimmed } : {}),
        }),
      },
      SERVER_REQUEST_TIMEOUT_MS
    );
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      usedServerKey?: boolean;
    };
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `Connection test failed (HTTP ${res.status}).`);
    }
    return { usedServerKey: Boolean(data.usedServerKey) };
  }

  if (!trimmed) {
    throw new Error('API key cannot be empty.');
  }
  if (provider === 'gemini') {
    await callGemini(trimmed, model, "Ping: reply with 'OK'", 32);
  } else {
    await callGroq(trimmed, model, 'You are a helpful assistant.', "Ping: reply with 'OK'", 32);
  }
  return { usedServerKey: false };
}

/**
 * Progressively translates subtitle cues in chunks, prioritizing the chunk
 * nearest `startCueIndex` and routing via `/api/ai/translate` when available.
 */
export async function translateSubtitleCues(
  cues: SubtitleCue[],
  targetLangName: string,
  ai: AiTranslationSettings,
  options?: {
    startCueIndex?: number;
    serverAvailable?: boolean;
    signal?: AbortSignal;
    onProgress?: (translatedCount: number, totalCount: number, updatedCues: SubtitleCue[]) => void;
  }
): Promise<SubtitleCue[]> {
  if (!cues.length) return [];

  const working: SubtitleCue[] = cues.map((c) => ({ ...c }));
  const total = working.length;
  const totalChunks = Math.ceil(total / CHUNK_SIZE);
  const startCue = Math.max(0, Math.min(total - 1, options?.startCueIndex ?? 0));
  const startChunk = Math.floor(startCue / CHUNK_SIZE);

  const chunkOrder: number[] = [];
  for (let c = startChunk; c < totalChunks; c++) chunkOrder.push(c);
  for (let c = 0; c < startChunk; c++) chunkOrder.push(c);

  const systemPrompt =
    `You are a professional movie subtitle translator. Translate each numbered subtitle line into natural, idiomatic ${targetLangName}. ` +
    `Keep the exact [number] prefix on every line, keep ' | ' where a subtitle has multiple lines, and return ONLY the translated numbered lines with no explanations or extra text.`;

  let translatedCount = 0;

  for (let step = 0; step < chunkOrder.length; step++) {
    if (options?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const chunkIdx = chunkOrder[step];
    const start = chunkIdx * CHUNK_SIZE;
    const end = Math.min(total, start + CHUNK_SIZE);

    if (options?.serverAvailable) {
      const lines = [];
      for (let i = start; i < end; i++) {
        lines.push({ index: i, text: working[i].text });
      }

      const payload: Record<string, unknown> = {
        lines,
        targetLanguage: targetLangName,
        provider: ai.provider,
        groqModel: ai.groqModel,
        geminiModel: ai.geminiModel,
        fallbackEnabled: ai.fallbackEnabled,
      };
      if (ai.groqApiKey.trim()) payload.groqApiKey = ai.groqApiKey.trim();
      if (ai.geminiApiKey.trim()) payload.geminiApiKey = ai.geminiApiKey.trim();

      const res = await fetchWithTimeout(
        '/api/ai/translate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        SERVER_REQUEST_TIMEOUT_MS,
        options?.signal
      );

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        translations?: Record<string, string>;
      };
      if (!res.ok || !data.ok || !data.translations) {
        throw new Error(data.error || `Server translation failed (HTTP ${res.status}).`);
      }

      for (let i = start; i < end; i++) {
        const translated = data.translations[String(i)];
        if (typeof translated === 'string' && translated.trim()) {
          working[i] = { ...working[i], text: translated.trim() };
        }
      }
    } else {
      const payloadLines: string[] = [];
      for (let i = start; i < end; i++) {
        payloadLines.push(`[${i}] ${working[i].text.replace(/\n+/g, ' | ')}`);
      }

      const rawOut = await runWithFailover(
        ai,
        systemPrompt,
        payloadLines.join('\n'),
        4096,
        options?.signal
      );

      for (const line of rawOut.split('\n')) {
        const m = line.trim().match(/^\[?(\d+)\]?\s*[:.\-)]?\s*(.+)$/);
        if (!m) continue;
        const idx = Number(m[1]);
        if (!Number.isInteger(idx) || idx < start || idx >= end) continue;
        const translated = m[2].replace(/\s*\|\s*/g, '\n').trim();
        if (translated) {
          working[idx] = { ...working[idx], text: translated };
        }
      }
    }

    translatedCount += end - start;
    options?.onProgress?.(translatedCount, total, working);

    if (step + 1 < chunkOrder.length) {
      await sleep(250, options?.signal);
    }
  }

  return working;
}
