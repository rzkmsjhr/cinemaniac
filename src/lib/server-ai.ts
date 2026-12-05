import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { geminiCandidates, groqCandidates } from './ai';
import { DEFAULT_AI_SETTINGS } from './constants';
import type { AiProvider } from './types';

const PER_MODEL_TIMEOUT_MS = 15000;
let dotEnvLoaded = false;

/**
 * Loads missing variables from `.env` in the working directory once so
 * standalone Node builds (`node ./dist/server/entry.mjs`) pick up `.env`.
 */
export function loadDotEnvOnce(): void {
  if (dotEnvLoaded) return;
  dotEnvLoaded = true;
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!existsSync(envPath)) return;
    const raw = readFileSync(envPath, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    /* Non-fatal if .env cannot be read */
  }
}

function readEnv(name: string): string {
  loadDotEnvOnce();
  return (process.env[name] || '').trim();
}

export interface ServerAiStatusResponse {
  groqConfigured: boolean;
  geminiConfigured: boolean;
  defaultProvider: AiProvider;
  defaultGroqModel: string;
  defaultGeminiModel: string;
}

export function getServerAiStatus(): ServerAiStatusResponse {
  const groqConfigured = Boolean(readEnv('GROQ_API_KEY'));
  const geminiConfigured = Boolean(readEnv('GEMINI_API_KEY'));
  const rawDefault = readEnv('AI_DEFAULT_PROVIDER').toLowerCase();

  let defaultProvider: AiProvider = rawDefault === 'gemini' ? 'gemini' : DEFAULT_AI_SETTINGS.provider;
  if (!rawDefault && !groqConfigured && geminiConfigured) {
    defaultProvider = 'gemini';
  }

  return {
    groqConfigured,
    geminiConfigured,
    defaultProvider,
    defaultGroqModel: readEnv('GROQ_MODEL') || DEFAULT_AI_SETTINGS.groqModel,
    defaultGeminiModel: readEnv('GEMINI_MODEL') || DEFAULT_AI_SETTINGS.geminiModel,
  };
}

/**
 * Rejects cross-origin POST requests while supporting reverse-proxied hosts.
 */
export function isAllowedSameOriginPost(request: Request, url: URL): boolean {
  const fetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (fetchSite === 'cross-site') return false;

  const origin = request.headers.get('origin');
  if (!origin) return true;

  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.origin === url.origin) return true;
    const forwardedHost = (
      request.headers.get('x-forwarded-host') ||
      request.headers.get('host') ||
      ''
    )
      .split(',')[0]
      .trim()
      .toLowerCase();
    return Boolean(forwardedHost && parsedOrigin.host.toLowerCase() === forwardedHost);
  } catch {
    return false;
  }
}

function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function sanitizeSecrets(message: string, secrets: string[]): string {
  let out = message;
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed) {
      out = out.split(trimmed).join('[redacted]');
    }
  }
  return out;
}

function parseProviderError(raw: string, providerLabel: string, secrets: string[]): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    const msg = parsed?.error?.message;
    if (msg) {
      if (msg.includes('high demand') || msg.includes('503') || msg.includes('UNAVAILABLE')) {
        return `${providerLabel} is temporarily experiencing high demand. Try again shortly or switch models.`;
      }
      return sanitizeSecrets(`${providerLabel} error: ${msg}`, secrets);
    }
  } catch {}
  return `${providerLabel} request failed.`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PER_MODEL_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callServerGroq(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number
): Promise<string> {
  const url = 'https://api.groq.com/openai/v1/chat/completions';
  const candidates = groqCandidates(model);
  let lastErr = '';

  for (let i = 0; i < candidates.length; i++) {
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
      res = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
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
    const parsed = parseProviderError(errText, 'Groq', [apiKey]);
    if (res.status === 401 || res.status === 403) {
      throw new Error(parsed);
    }
    lastErr = parsed;
    if (i + 1 < candidates.length) {
      await sleep(80);
    }
  }

  throw new Error(lastErr || 'Groq request failed across all fallback models.');
}

async function callServerGemini(
  apiKey: string,
  model: string,
  prompt: string,
  maxTokens: number
): Promise<string> {
  const candidates = geminiCandidates(model);
  let lastErr = '';

  for (let i = 0; i < candidates.length; i++) {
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
      res = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: genCfg,
        }),
      });
    } catch {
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
    const parsed = parseProviderError(errText, 'Gemini', [apiKey]);
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      throw new Error(parsed);
    }
    lastErr = parsed;
    if (i + 1 < candidates.length) {
      await sleep(80);
    }
  }

  throw new Error(lastErr || 'Gemini request failed across all fallback models.');
}

function resolveKeys(opts?: { groqApiKey?: string; geminiApiKey?: string }) {
  return {
    groqKey: (opts?.groqApiKey || '').trim() || readEnv('GROQ_API_KEY'),
    geminiKey: (opts?.geminiApiKey || '').trim() || readEnv('GEMINI_API_KEY'),
  };
}

export async function testServerAiConnection(opts: {
  provider: AiProvider;
  model?: string;
  apiKey?: string;
}): Promise<{ usedServerKey: boolean }> {
  const usedServerKey = !(opts.apiKey || '').trim();
  const status = getServerAiStatus();
  const key =
    (opts.apiKey || '').trim() ||
    (opts.provider === 'gemini' ? readEnv('GEMINI_API_KEY') : readEnv('GROQ_API_KEY'));

  if (!key) {
    const envVar = opts.provider === 'gemini' ? 'GEMINI_API_KEY' : 'GROQ_API_KEY';
    throw new Error(`No API key provided and ${envVar} is not set in server .env.`);
  }

  if (opts.provider === 'gemini') {
    await callServerGemini(key, opts.model || status.defaultGeminiModel, "Ping: reply with 'OK'", 32);
  } else {
    await callServerGroq(
      key,
      opts.model || status.defaultGroqModel,
      'You are a helpful assistant.',
      "Ping: reply with 'OK'",
      32
    );
  }

  return { usedServerKey };
}

export interface ServerSubtitleLine {
  index: number;
  text: string;
}

export async function translateChunkOnServer(
  lines: ServerSubtitleLine[],
  targetLanguage: string,
  opts: {
    provider?: AiProvider;
    groqModel?: string;
    geminiModel?: string;
    fallbackEnabled?: boolean;
    groqApiKey?: string;
    geminiApiKey?: string;
  }
): Promise<Record<number, string>> {
  const status = getServerAiStatus();
  const provider: AiProvider = opts.provider === 'gemini' ? 'gemini' : 'groq';
  const groqModel = (opts.groqModel || '').trim() || status.defaultGroqModel;
  const geminiModel = (opts.geminiModel || '').trim() || status.defaultGeminiModel;
  const fallbackEnabled = opts.fallbackEnabled !== false;
  const { groqKey, geminiKey } = resolveKeys(opts);

  const systemPrompt =
    `You are a professional movie subtitle translator. Translate each numbered subtitle line into natural, idiomatic ${targetLanguage}. ` +
    `Keep the exact [number] prefix on every line, keep ' | ' where a subtitle has multiple lines, and return ONLY the translated numbered lines with no explanations or extra text.`;

  const userContent = lines
    .map((l) => `[${l.index}] ${l.text.replace(/\n+/g, ' | ')}`)
    .join('\n');
  const fullGeminiPrompt = `${systemPrompt}\n\n${userContent}`;

  let rawOut: string;
  if (provider === 'gemini') {
    if (!geminiKey) {
      if (fallbackEnabled && groqKey) {
        rawOut = await callServerGroq(groqKey, groqModel, systemPrompt, userContent, 4096);
      } else {
        throw new Error('GEMINI_API_KEY is not set in server .env and no key override was provided.');
      }
    } else {
      try {
        rawOut = await callServerGemini(geminiKey, geminiModel, fullGeminiPrompt, 4096);
      } catch (primaryErr) {
        if (fallbackEnabled && groqKey) {
          rawOut = await callServerGroq(groqKey, groqModel, systemPrompt, userContent, 4096);
        } else {
          throw primaryErr;
        }
      }
    }
  } else {
    if (!groqKey) {
      if (fallbackEnabled && geminiKey) {
        rawOut = await callServerGemini(geminiKey, geminiModel, fullGeminiPrompt, 4096);
      } else {
        throw new Error('GROQ_API_KEY is not set in server .env and no key override was provided.');
      }
    } else {
      try {
        rawOut = await callServerGroq(groqKey, groqModel, systemPrompt, userContent, 4096);
      } catch (primaryErr) {
        if (fallbackEnabled && geminiKey) {
          rawOut = await callServerGemini(geminiKey, geminiModel, fullGeminiPrompt, 4096);
        } else {
          throw primaryErr;
        }
      }
    }
  }

  const allowedIndices = new Set(lines.map((l) => l.index));
  const translations: Record<number, string> = {};
  for (const line of rawOut.split('\n')) {
    const m = line.trim().match(/^\[?(\d+)\]?\s*[:.\-)]?\s*(.+)$/);
    if (!m) continue;
    const idx = Number(m[1]);
    if (!Number.isInteger(idx) || !allowedIndices.has(idx)) continue;
    const translated = m[2].replace(/\s*\|\s*/g, '\n').trim();
    if (translated) {
      translations[idx] = translated;
    }
  }

  return translations;
}
