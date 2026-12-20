/** Multi-provider AI agent with circuit breaker, retries and tool calling. */

import type { AppContext } from '../context.js';

import { searchStations, searchTrains, getLiveStatus, getSchedule } from './rail.js';

import { getCurrentWeather } from './weather.js';

import { geocode, directions } from './maps.js';



export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; name?: string; tool_call_id?: string }



export interface ToolCall { name: string; arguments: Record<string, unknown>; result: unknown }



export interface ChatResult { reply: string; provider: string; toolCalls: ToolCall[]; model: string }



const GEMINI_FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];

const OPENROUTER_FALLBACK_MODELS = ['nvidia/nemotron-3.5-lightning:free', 'nvidia/nemotron-3.5-super-vl:free', 'z-ai/glm-5.3:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'];



function uniqueModels(primary: string, fallbacks: string[]): string[] {

  const out: string[] = [];

  const seen = new Set<string>();

  for (const m of [primary, ...fallbacks]) {

    const s = (m || '').trim();

    if (!s || seen.has(s)) continue;

    seen.add(s);

    out.push(s);

  }

  return out;

}



const TOOLS = [

  {

    type: 'function',

    function: {

      name: 'search_trains',

      description: 'Search trains by number or name.',

      parameters: { type: 'object', properties: { q: { type: 'string' }, limit: { type: 'number' } }, required: ['q'] },

    },

  },

  {

    type: 'function',

    function: {

      name: 'search_stations',

      description: 'Search railway stations by name or code.',

      parameters: { type: 'object', properties: { q: { type: 'string' }, limit: { type: 'number' } }, required: ['q'] },

    },

  },

  {

    type: 'function',

    function: {

      name: 'get_train_live',

      description: 'Get live running status for a train on a date (YYYY-MM-DD).',

      parameters: { type: 'object', properties: { trainNumber: { type: 'string' }, date: { type: 'string' } }, required: ['trainNumber'] },

    },

  },

  {

    type: 'function',

    function: {

      name: 'get_train_schedule',

      description: 'Get full timetable for a train.',

      parameters: { type: 'object', properties: { trainNumber: { type: 'string' } }, required: ['trainNumber'] },

    },

  },

  {

    type: 'function',

    function: {

      name: 'get_weather',

      description: 'Get current weather for a city or station code.',

      parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },

    },

  },

  {

    type: 'function',

    function: {

      name: 'geocode',

      description: 'Geocode an address to lat/lng.',

      parameters: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },

    },

  },

  {

    type: 'function',

    function: {

      name: 'directions',

      description: 'Get walking/driving/transit directions between two places.',

      parameters: { type: 'object', properties: { origin: { type: 'string' }, destination: { type: 'string' }, mode: { type: 'string' } }, required: ['origin', 'destination'] },

    },

  },

];



async function executeTool(ctx: AppContext, name: string, args: Record<string, unknown>): Promise<unknown> {

  try {

    switch (name) {

      case 'search_trains': return await searchTrains(ctx, String(args.q), Number(args.limit) || 10);

      case 'search_stations': return await searchStations(ctx, String(args.q), Number(args.limit) || 10);

      case 'get_train_live': {

        const d = args.date ? String(args.date) : new Date().toISOString().slice(0, 10);

        return await getLiveStatus(ctx, String(args.trainNumber), d);

      }

      case 'get_train_schedule': return await getSchedule(ctx, String(args.trainNumber));

      case 'get_weather': return await getCurrentWeather(ctx, { city: String(args.city) });

      case 'geocode': return await geocode(ctx, String(args.address));

      case 'directions': return await directions(ctx, String(args.origin), String(args.destination), (args.mode as any) || 'walking');

      default: return { error: 'unknown tool' };

    }

  } catch (e) {

    return { error: e instanceof Error ? e.message : String(e) };

  }

}



// Circuit breaker state per provider

interface CBState { failures: number; openUntil: number }

const cb: Record<string, CBState> = {};

function cbOpen(provider: string, threshold: number, cooldownMs: number): boolean {

  const s = cb[provider];

  if (!s) return false;

  if (s.failures >= threshold && Date.now() < s.openUntil) return true;

  if (Date.now() >= s.openUntil) { s.failures = 0; }

  return false;

}

function cbFail(provider: string, threshold: number, cooldownMs: number) {

  const s = cb[provider] ?? (cb[provider] = { failures: 0, openUntil: 0 });

  s.failures += 1;

  if (s.failures >= threshold) s.openUntil = Date.now() + cooldownMs;

}

function cbOk(provider: string) {

  const s = cb[provider];

  if (s) { s.failures = 0; s.openUntil = 0; }

}



async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {

  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

}



async function callOpenRouter(ctx: AppContext, messages: ChatMessage[], toolCalls: ToolCall[]): Promise<{ reply: string; model: string }> {

  const cfg = ctx.config.ai.openrouter;

  if (!cfg.apiKey) throw new Error('OpenRouter not configured');

  const url = `${cfg.baseUrl}/chat/completions`;

  const body: any = { model: cfg.model, messages, tools: TOOLS, tool_choice: 'auto' };

  const res = await fetch(url, {

    method: 'POST',

    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },

    body: JSON.stringify(body),

  });

  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${await res.text()}`);

  const j = await res.json() as any;

  const msg = j?.choices?.[0]?.message;

  if (!msg) throw new Error('OpenRouter empty response');

  // Handle tool calls

  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {

    const newMessages: ChatMessage[] = [...messages, msg];

    for (const tc of msg.tool_calls) {

      const fn = tc.function?.name;

      let args: Record<string, unknown> = {};

      try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}

      const result = await executeTool(ctx, fn, args);

      toolCalls.push({ name: fn, arguments: args, result });

      newMessages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result).slice(0, 8000), name: fn });

    }

    // recurse one more round handled by caller loop; here just return intermediate? We'll handle loop in chat()

    return { reply: msg.content ?? '', model: cfg.model };

  }

  return { reply: msg.content ?? '', model: cfg.model };

}



async function callGemini(ctx: AppContext, messages: ChatMessage[], modelOverride?: string): Promise<{ reply: string; model: string }> {

  const cfg = ctx.config.ai.gemini;

  if (!cfg.apiKey) throw new Error('Gemini not configured');

  const modelsToTry = modelOverride ? [modelOverride] : uniqueModels(cfg.model, GEMINI_FALLBACK_MODELS);

  let lastError: Error | null = null;

  for (const model of modelsToTry) {

    try {

      // Convert messages to Gemini contents

      const contents = messages.filter(m => m.role !== 'system').map(m => ({

        role: m.role === 'assistant' ? 'model' : 'user',

        parts: [{ text: m.content }],

      }));

      const systemInstruction = messages.find(m => m.role === 'system')?.content;

      const url = `${cfg.baseUrl}/models/${model}:generateContent?key=${cfg.apiKey}`;

      const body: any = { contents };

      if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };

      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

      if (!res.ok) {

        const t = await res.text();

        lastError = new Error(`Gemini ${res.status}: ${t}`);

        // Fallback on model-related or transient errors

        if (res.status === 404 || res.status === 429 || /model|not found|unavailable|invalid/i.test(t)) continue;

        throw lastError;

      }

      const j = await res.json() as any;

      const text = j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join('') ?? '';

      return { reply: text, model };

                  } catch (e) {
                lastError = e instanceof Error ? e : new Error(String(e));
                continue;
              }

  }

  throw lastError ?? new Error('Gemini all models failed');

}



async function callCloudflare(ctx: AppContext, messages: ChatMessage[]): Promise<{ reply: string; model: string }> {

  const cfg = ctx.config.ai.cloudflare;

  if (!cfg.accountId || !cfg.apiToken) throw new Error('Cloudflare not configured');

  const url = `${cfg.baseUrl}/accounts/${cfg.accountId}/ai/run/${cfg.model}`;

  const res = await fetch(url, {

    method: 'POST',

    headers: { Authorization: `Bearer ${cfg.apiToken}`, 'Content-Type': 'application/json' },

    body: JSON.stringify({ messages }),

  });

  if (!res.ok) throw new Error(`Cloudflare ${res.status}: ${await res.text()}`);

  const j = await res.json() as any;

  const reply = j?.result?.response ?? j?.result?.output ?? '';

  return { reply: typeof reply === 'string' ? reply : JSON.stringify(reply), model: cfg.model };

}





// Convert OpenAI-style chat messages to Gemini contents + system instruction.

function toGeminiContents(messages: ChatMessage[]): { contents: any[]; systemInstruction?: string } {

  const system = messages.find(m => m.role === 'system')?.content;

  const contents: any[] = [];

  for (const m of messages) {

    if (m.role === 'system') continue;

    if (m.role === 'user') {

      contents.push({ role: 'user', parts: [{ text: m.content }] });

      continue;

    }

    if (m.role === 'assistant') {

      if ((m as any)._geminiParts) {

        contents.push({ role: 'model', parts: (m as any)._geminiParts });

        continue;

      }

      const parts: any[] = [];

      if (m.content) parts.push({ text: m.content });

      const tc = (m as any).tool_calls;

      if (Array.isArray(tc)) {

        for (const t of tc) {

          let args: any = {};

          try { args = JSON.parse(t?.function?.arguments || '{}'); } catch {}

          parts.push({ functionCall: { name: t?.function?.name, args } });

        }

      }

      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });

      continue;

    }

    if (m.role === 'tool') {

      // function response must be an object for Gemini; wrap arrays/primitives.

      let resp: any = {};

      try {

        const parsed = JSON.parse(m.content);

        if (Array.isArray(parsed)) resp = { result: parsed };

        else if (parsed && typeof parsed === 'object') resp = parsed;

        else resp = { result: parsed };

      } catch { resp = { result: m.content }; }

      contents.push({ role: 'user', parts: [{ functionResponse: { name: m.name ?? 'tool', response: resp } }] });

      continue;

    }

  }

  return { contents, systemInstruction: system };

}



export async function chat(ctx: AppContext, messages: ChatMessage[], opts: { maxToolRounds?: number } = {}): Promise<ChatResult> {

  const cfg = ctx.config.ai;

  const maxRounds = opts.maxToolRounds ?? cfg.maxToolRounds;

  const order = cfg.providerOrder;

  const timeoutMs = cfg.requestTimeoutSeconds * 1000;

  const cooldownMs = cfg.circuitBreakerCooldownSeconds * 1000;

  const threshold = cfg.circuitBreakerThreshold;



  const toolCalls: ToolCall[] = [];

  let currentMessages: ChatMessage[] = [...messages];

  let lastError: Error | null = null;



  for (let round = 0; round < maxRounds; round++) {

    let gotToolCalls = false;

    let providerUsed = '';

    let modelUsed = '';

    let replyText = '';



    for (const provider of order) {

      if (cbOpen(provider, threshold, cooldownMs)) continue;

      const attempts = cfg.maxRetries + 1;

      for (let a = 0; a < attempts; a++) {

        try {

          if (provider === 'openrouter') {

            const cfgp = cfg.openrouter;

            if (!cfgp.apiKey) throw new Error('not configured');

            const modelsToTry = uniqueModels(cfgp.model, OPENROUTER_FALLBACK_MODELS);

            let modelSucceeded = false;

            for (const model of modelsToTry) {

              try {

                const url = `${cfgp.baseUrl}/chat/completions`;

                const useTools = round < maxRounds - 1;
                const body: any = { model, messages: currentMessages };
                if (useTools) { body.tools = TOOLS; body.tool_choice = 'auto'; }

                const res = await withTimeout(fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${cfgp.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), timeoutMs);

                if (!res.ok) {

                  const t = await res.text();

                  const err = new Error(`OpenRouter ${res.status}: ${t}`);

                  if (res.status === 404 || res.status === 429 || /model|degraded|unavailable|invalid/i.test(t)) { lastError = err; continue; }

                  throw err;

                }

                const j = await res.json() as any;

                const msg = j?.choices?.[0]?.message;

                if (!msg) throw new Error('empty response');

                if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {

                  const newMessages: ChatMessage[] = [...currentMessages, msg];

                  for (const tc of msg.tool_calls) {

                    const fn = tc.function?.name;

                    let args: Record<string, unknown> = {};

                    try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}

                    const result = await executeTool(ctx, fn, args);

                    toolCalls.push({ name: fn, arguments: args, result });

                    newMessages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result).slice(0, 8000), name: fn });

                  }

                  currentMessages = newMessages;

                  gotToolCalls = true;

                  providerUsed = provider;

                  modelUsed = model;

                  replyText = msg.content ?? '';

                } else {

                  replyText = msg.content ?? '';

                  providerUsed = provider;

                  modelUsed = model;

                }

                cbOk(provider);

                modelSucceeded = true;

                break;

              } catch (e) {

                lastError = e instanceof Error ? e : new Error(String(e));

                continue;

              }

            }

            if (!modelSucceeded) {

              cbFail(provider, threshold, cooldownMs);

              continue;

            }

            if (!gotToolCalls) {

              return { reply: replyText, provider: providerUsed, toolCalls, model: modelUsed };

            }

            break;

                    } else if (provider === 'gemini') {
            const cfgg = ctx.config.ai.gemini;

            if (!cfgg.apiKey) throw new Error('not configured');

            const modelsToTry = uniqueModels(cfgg.model, GEMINI_FALLBACK_MODELS);

            const geminiTools = [{ functionDeclarations: TOOLS.map((t: any) => ({ name: t.function.name, description: t.function.description, parameters: t.function.parameters })) }];

            let modelSucceeded = false;

            for (const model of modelsToTry) {

              try {

                const { contents, systemInstruction } = toGeminiContents(currentMessages);

                const useTools = round < maxRounds - 1;
                const body: any = { contents };
                if (useTools) body.tools = geminiTools;

                if (systemInstruction) body.systemInstruction = { parts: [{ text: systemInstruction }] };

                const url = `${cfgg.baseUrl}/models/${model}:generateContent?key=${cfgg.apiKey}`;

                const res = await withTimeout(fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), timeoutMs);

                if (!res.ok) {

                  const t = await res.text();

                  const err = new Error(`Gemini ${res.status}: ${t}`);

                  if (res.status === 404 || res.status === 429 || /model|not found|unavailable|invalid/i.test(t)) { lastError = err; continue; }

                  throw err;

                }

                const j = await res.json() as any;

                const parts = j?.candidates?.[0]?.content?.parts ?? [];

                const functionCalls = parts.filter((p: any) => p?.functionCall).map((p: any) => p.functionCall);

                const text = parts.filter((p: any) => typeof p?.text === 'string').map((p: any) => p.text).join('');

                if (functionCalls.length) {

                  const newMessages: ChatMessage[] = [...currentMessages, { role: 'assistant', content: text, tool_calls: functionCalls.map((fc: any, i: number) => ({ id: `gemini_${i}`, type: 'function', function: { name: fc.name, arguments: JSON.stringify(fc.args || {}) } })), _geminiParts: parts } as any];

                  for (let i = 0; i < functionCalls.length; i++) {

                    const fc = functionCalls[i];

                    let args: Record<string, unknown> = {};

                    try { args = (fc.args && typeof fc.args === 'object') ? fc.args : JSON.parse(fc.args || '{}'); } catch {}

                    const result = await executeTool(ctx, fc.name, args);

                    toolCalls.push({ name: fc.name, arguments: args, result });

                    newMessages.push({ role: 'tool', tool_call_id: `gemini_${i}`, name: fc.name, content: JSON.stringify(result).slice(0, 8000) });

                  }

                  currentMessages = newMessages;

                  gotToolCalls = true;

                  providerUsed = provider;

                  modelUsed = model;

                  replyText = text;

                } else {

                  replyText = text;

                  providerUsed = provider;

                  modelUsed = model;

                }

                cbOk(provider);

                modelSucceeded = true;

                break;

              } catch (e) {

                lastError = e instanceof Error ? e : new Error(String(e));

                continue;

              }

            }

                        if (!modelSucceeded) { cbFail(provider, threshold, cooldownMs); continue; }
            if (!gotToolCalls) {
              return { reply: replyText, provider: providerUsed, toolCalls, model: modelUsed };
            }
            break;
          } else if (provider === 'cloudflare') {

            const r = await withTimeout(callCloudflare(ctx, currentMessages), timeoutMs);

            replyText = r.reply; providerUsed = provider; modelUsed = r.model; cbOk(provider);

            return { reply: replyText, provider: providerUsed, toolCalls, model: modelUsed };

          }

                } catch (e) {
          lastError = e instanceof Error ? e : new Error(String(e));
          cbFail(provider, threshold, cooldownMs);
          // retry
        }

        if (gotToolCalls) break;

      }

      if (gotToolCalls) break;

    }

    if (!gotToolCalls) {

      // no tool calls this round and no return? should have returned

      if (replyText) return { reply: replyText, provider: providerUsed, toolCalls, model: modelUsed };

      break;

    }

  }



  // If we exit loop without final reply, try once more for final text

  for (const provider of order) {

    if (cbOpen(provider, threshold, cooldownMs)) continue;

    try {

      if (provider === 'openrouter') {

        const cfgp = cfg.openrouter;

        if (!cfgp.apiKey) continue;

        for (const model of uniqueModels(cfgp.model, OPENROUTER_FALLBACK_MODELS)) {

          try {

            const res = await withTimeout(fetch(`${cfgp.baseUrl}/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${cfgp.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: currentMessages }) }), timeoutMs);

            if (!res.ok) continue;

            const j = await res.json() as any;

            const text = j?.choices?.[0]?.message?.content ?? '';

            if (text) return { reply: text, provider, toolCalls, model };

          } catch {}

        }

      } else if (provider === 'gemini') {

        const r = await withTimeout(callGemini(ctx, currentMessages), timeoutMs);

        if (r.reply) return { reply: r.reply, provider, toolCalls, model: r.model };

      } else if (provider === 'cloudflare') {

        const r = await withTimeout(callCloudflare(ctx, currentMessages), timeoutMs);

        if (r.reply) return { reply: r.reply, provider, toolCalls, model: r.model };

      }

    } catch {}

  }



  throw lastError ?? new Error('All AI providers failed');

}