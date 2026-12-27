/**
 * What answers when the phone works without the PC: cloud keys, free and paid (yours, or
 * the PC's, copied when you link), and Google's Gemma running on the phone itself.
 * One that fails hands over to the next, which on the PC is OmniRoute's job.
 */
import { Channel, invoke } from '@tauri-apps/api/core';
import { withImage, type PhoneLink } from './phone';
import { clearVaultPcKeys, readVaultPcKeys, writeVaultPcKeys, type VaultPcKeys } from './vault';

type Msg = { role: string; content: string };
type Other = { base: string; key: string; model: string };
export type Provider = 'nvidia' | 'openrouter' | 'google' | 'claude' | 'openai';
/** The ones that cost you money. They answer only after you switch one on. The custom
 * provider is not paid-gated: it has its own switch (link.cloudOn), because it may be
 * a free local service. 'other' stays in the type only so old saved links still parse. */
export type Paid = 'claude' | 'openai' | 'other';
export const FREE: Provider[] = ['nvidia', 'openrouter', 'google'];
export type AiKeys = VaultPcKeys;
export type Route = { name: string; url: string; key: string; body: Record<string, unknown>; custom?: boolean } | { name: 'Gemma' };

// Checked 2026-12-21. The free ones are tried in this order. `sees`: the ones for pictures.
// reasoning_effort none: answer now instead of thinking silently first.
// `drives`: the ones that find their way around a phone for Pilot (tested 2026-12-22; the light ones tap at random).
const CLOUDS: Record<Provider, { name: string; base: string; text: string[]; sees: string[]; drives?: string[]; more: object }> = {
  nvidia: {
    name: 'NVIDIA',
    base: 'https://integrate.api.nvidia.com/v1',
    text: ['nvidia/nemotron-3.5-lightning-30b-a3b'],
    sees: ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/nemotron-3.5-super-vl-120b-a12b'],
    drives: ['nvidia/nemotron-3.5-super-vl-120b-a12b'],
    more: { reasoning_effort: 'none' },
  },
  openrouter: {
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    text: ['nvidia/nemotron-3.5-lightning:free', 'z-ai/glm-5.3:free'],
    sees: ['google/gemma-4-26b-a4b-it:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3.5-super-vl:free'],
    drives: ['nvidia/nemotron-3.5-super-vl:free', 'z-ai/glm-5.3:free'],
    more: { reasoning_effort: 'none' },
  },
  google: {
    name: 'Google',
    base: 'https://generativelanguage.googleapis.com/v1beta/openai',
    text: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    sees: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    drives: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'], // lite: when flash is overloaded (issue #312)
    more: { reasoning_effort: 'low', max_tokens: 2000 }, // it can't stop thinking, and that counts as length
  },
  claude: {
    name: 'Claude',
    base: 'https://api.anthropic.com/v1',
    text: ['claude-haiku-5-5'],
    sees: ['claude-haiku-5-5'],
    more: {},
  },
  openai: {
    name: 'OpenAI',
    base: 'https://api.openai.com/v1',
    text: ['gpt-6-luna'],
    sees: ['gpt-6-luna'],
    more: { reasoning_effort: 'none' },
  },
};


// ------------------------------------------------------- the custom provider
/** The exact chat endpoint a base address means, or '' when it is not a usable
 * http(s) address. Shown in Settings so there is no guessing: a bare host gets
 * /v1/chat/completions, any other path gets /chat/completions appended, and a
 * full .../chat/completions address is left alone. */
export function chatUrl(base: string): string {
  let u: URL;
  try {
    u = new URL(base.trim());
  } catch {
    return '';
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return '';
  const path = u.pathname.replace(/\/+$/, '');
  u.pathname = path.endsWith('/chat/completions') ? path : `${path || '/v1'}/chat/completions`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

/** On this phone or the home network: plain http is allowed only to these. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Why this custom setup cannot be used yet, or '' when it can. The key may be
 * empty (a local service); the address and the model may not. */
export function customProblem(base: string, model: string): string {
  const url = chatUrl(base);
  if (!base.trim()) return 'Add the API address, like http://127.0.0.1:20128/v1 for 9Router on this phone.';
  if (!url) return 'That address doesn’t look right. It should start with https:// (or http:// for a service on this phone), with no password in it.';
  const host = new URL(url).hostname;
  if (host.includes('_')) return 'That address has an underscore in its name, which Android refuses. Use the service’s IP address or its .local name instead.';
  if (url.startsWith('http://') && !(host === 'localhost' || host === '::1' || host.startsWith('127.') || host.endsWith('.local')))
    return isLocalHost(host)
      ? 'Android blocks plain http to a home-network address by number. Use 127.0.0.1 if the service runs on this phone, its .local name, or its https:// address.'
      : 'Plain http is only allowed to this phone or your home network, because the key and your words would travel unencrypted. Use the https:// address for a service on the internet.';
  if (!model.trim()) return 'Add the model name exactly as that service calls it.';
  return '';
}

/** Configured enough to answer: a usable address and a model. The key is optional. */
export const customReady = (base: string, model: string): boolean => !customProblem(base, model);

/** The honest label for the one fallthrough in routes(): the custom provider is
 * switched on but nothing usable is behind it, so another brain answers. That
 * must never look like the private/local service answered, so the answer (chat)
 * or Pilot's report carries this note naming who really answered. Empty when
 * the custom provider is off, or on and ready (then it answers alone). */
export function skippedCustomNotice(link: PhoneLink, pc: AiKeys, answering: string[], pilot = false): string {
  if (!(link.cloudOn || link.paid === 'other')) return '';
  if (customReady(link.cloudBase, link.cloudModel)) return '';
  if (pc.other && customReady(pc.other.base, pc.other.model)) return '';
  const who = [...new Set(answering)].join(' or ');
  if (!who) return '';
  return pilot
    ? `Note: your custom provider is on but not set up, so Pilot used ${who}, not your custom provider. Finish it or switch it off in Settings, AI and keys.`
    : `Note: your custom provider is on but not set up, so ${who} answered, not your custom provider. Finish it or switch it off in Settings, AI and keys.`;
}

/** Tell the app's own code (BrainPlugin.kt) the one custom address the user set up,
 * so the key is only ever sent there. Rejects when the address is not allowed. */
export async function allowCustom(url: string): Promise<void> {
  await invoke('plugin:ultronbrain|customhost', { url });
}

/** Forget the custom address in the app's own code (provider removed). */
export async function clearCustom(): Promise<void> {
  await invoke('plugin:ultronbrain|customclear').catch(() => undefined);
}

// ----------------------------------------------------- the PC's keys on the phone
export function pcKeys(): AiKeys {
  return readVaultPcKeys();
}

export const forgetPcKeys = (): void => {
  void clearVaultPcKeys();
};

/** Drop the PC's Claude/OpenAI keys but keep its custom service. */
export const forgetPaidPcKeysKeepOther = (): void => {
  const next = { ...readVaultPcKeys() };
  delete next.claude;
  delete next.openai;
  void writeVaultPcKeys(next);
};

export const forgetPaidPcKeys = (): void => {
  const next = { ...readVaultPcKeys() };
  delete next.claude;
  delete next.openai;
  delete next.other;
  void writeVaultPcKeys(next);
};

/** Copy the PC's AI keys, each time the phone links. Paid keys stay on the PC unless requested. */
export async function copyPcKeys(address: string, key: string, includePaid = false): Promise<boolean> {
  try {
    const query = includePaid ? '?paid=1' : '';
    const r = await fetch(`${address}/v1/ultron/phone/keys${query}`, {
      headers: { 'X-Ultron-Phone': key },
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return false;
    const data = (await r.json()) as AiKeys;
    if (includePaid) {
      await writeVaultPcKeys(data);
      return true;
    }
    const next: AiKeys = { ...data };
    const paidAvail = new Set<string>(next.paid_available ?? []);
    for (const p of ['claude', 'openai', 'other'] as const) {
      if (next[p]) paidAvail.add(p);
      delete next[p];
    }
    if (paidAvail.size) next.paid_available = [...paidAvail];
    await writeVaultPcKeys(next);
    return true;
  } catch {
    return false;
  }
}

/** "nvapi-…", "sk-or-…", "AQ.…", "AIza…", "sk-ant-api…", "sk-proj-…": whose key it is, so nobody has to choose. */
export function keyOwner(key: string): Provider | null {
  const k = key.trim();
  if (/^sk-ant-api\S{20,}$/.test(k)) return 'claude';
  if (/^sk-(proj|svcacct)-\S{20,}$/.test(k)) return 'openai';
  return /^nvapi-\S{20,}$/.test(k) ? 'nvidia' : /^sk-or-\S{20,}$/.test(k) ? 'openrouter' : /^(AQ\.|AIza)\S{20,}$/.test(k) ? 'google' : null;
}

/** Names of the clouds the phone can use now. */
export const cloudNames = (link: PhoneLink, pc: AiKeys = pcKeys()): string[] => [...new Set(routes(link, pc, [], null, false).map((r) => r.name))];

/** Everything that may answer, in the order to try it. Your own key wins over the PC's. Never a paid AI you didn't switch on. */
export function routes(link: PhoneLink, pc: AiKeys, messages: Msg[], image: string | null, gemma: boolean, extra: object = {}, pilot = false): Route[] {
  const cloud: Route[] = [];
  const add = (name: string, o: Other, more: object = {}, custom = false) => {
    const body: Record<string, unknown> = { ...extra, ...more, model: o.model, messages: withImage(messages, image) };
    if (/^https:\/\/api\.(anthropic|openai)\.com\//.test(o.base)) {
      // Their new models refuse a temperature, and count silent thinking as length.
      delete body.temperature;
      delete body.max_tokens;
      body.max_completion_tokens = 2000;
    }
    cloud.push({ name, key: o.key, url: chatUrl(o.base), body, ...(custom ? { custom: true } : {}) });
  };
  if (link.cloudOn || link.paid === 'other') {
    // Chosen on purpose, so it answers alone: if it fails you hear why, instead of
    // a free cloud quietly answering in its name.
    if (customReady(link.cloudBase, link.cloudModel))
      add(link.cloudName.trim() || 'Your AI', { base: link.cloudBase, key: link.cloudKey, model: link.cloudModel }, {}, true);
    else if (pc.other && customReady(pc.other.base, pc.other.model)) add('Your PC’s AI', pc.other, {}, true);
    if (cloud.length) return cloud;
    // Switched on but nothing usable behind it (the PC was forgotten, say):
    // fall through to the other brains instead of answering with silence.
    // The answer carries skippedCustomNotice, so nobody mistakes another
    // brain's words for their private/local service's.
  }
  const free = FREE.filter((p) => !link.off.includes(p));
  for (const p of link.paid === 'claude' || link.paid === 'openai' ? [link.paid, ...free] : free) {
    const key = link[p] || pc[p];
    const models = (pilot && CLOUDS[p].drives) || (image ? CLOUDS[p].sees : CLOUDS[p].text);
    if (key) for (const model of models) add(CLOUDS[p].name, { base: CLOUDS[p].base, key, model }, CLOUDS[p].more);
  }
  if (!gemma) return cloud;
  return link.gemmaFirst ? [{ name: 'Gemma' }, ...cloud] : [...cloud, { name: 'Gemma' }];
}

// --------------------------------------------------------------------- asking
/** One line of an answer: the words meant for you, and separately any silent
 * thinking (reasoning_content) some services stream first. Also understands a
 * plain JSON answer from a service that ignored stream:true. Throws the
 * service's own error. */
export function sseParts(line: string): { content: string | null; reasoning: string | null } {
  const none = { content: null, reasoning: null };
  const raw = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
  if (!raw.startsWith('{')) return none; // [DONE], keepalives, comments
  let j;
  try {
    j = JSON.parse(raw);
  } catch {
    return none;
  }
  if (j.error) throw new Error(typeof j.error === 'string' ? j.error : j.error.message || 'stream error');
  const c = j.choices?.[0];
  const rawContent = c?.delta?.content ?? c?.message?.content ?? c?.text ?? null;
  const content = Array.isArray(rawContent)
    ? rawContent.map((part: { text?: string }) => part?.text ?? '').join('') || null
    : rawContent;
  const reasoning = c?.delta?.reasoning_content ?? c?.message?.reasoning_content ?? null;
  return { content: content || null, reasoning: reasoning || null };
}

/** One line of a streamed answer: its text, or null for anything else. Throws the service's error. */
export function sseText(line: string): string | null {
  const { content, reasoning } = sseParts(line);
  return content ?? reasoning;
}

/** Text as the app's own code (BrainPlugin.kt) sends it. */
async function* native(command: string, args: object, signal: AbortSignal): AsyncGenerator<string> {
  const got: string[] = [];
  let over = false;
  let failed: unknown = null;
  let wake = () => {};
  const onData = new Channel<{ text?: string; end?: boolean }>();
  onData.onmessage = (m) => {
    if (m.end) over = true;
    else if (m.text) got.push(m.text);
    wake();
  };
  const stop = () => {
    void invoke('plugin:ultronbrain|aistop').catch(() => undefined);
    wake();
  };
  signal.addEventListener('abort', stop);
  invoke(`plugin:ultronbrain|${command}`, { ...args, onData }).catch((e) => {
    failed = e ?? 'failed';
    wake();
  });
  try {
    for (;;) {
      signal.throwIfAborted();
      while (got.length) yield got.shift()!;
      if (failed) throw new Error(errorText(failed));
      if (over) return;
      await new Promise<void>((r) => (wake = r));
    }
  } finally {
    signal.removeEventListener('abort', stop);
    if (!over && !failed && !signal.aborted) stop();
  }
}

const NO_CORS = /^https:\/\/(integrate\.api\.nvidia\.com|api\.anthropic\.com|api\.z\.ai)\//; // refuse web pages

/** "401: <the service's own words, trimmed, key removed>" — enough to tell a bad
 * key from a wrong model name, without ever echoing the key back. */
export async function httpError(r: Response, key: string): Promise<string> {
  let detail = '';
  try {
    detail = (await r.text()).replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch {
    /* the status alone will have to do */
  }
  if (key) detail = detail.split(key).join('…');
  return detail ? `${r.status}: ${detail}` : String(r.status);
}

async function* web(url: string, key: string, body: string, signal: AbortSignal): AsyncGenerator<string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`; // a local service may want no key at all
  const r = await fetch(url, { method: 'POST', headers, body, signal });
  if (!r.ok || !r.body) throw new Error(await httpError(r, key));
  if ((r.headers.get('content-type') || '').includes('json')) {
    yield await r.text(); // it ignored stream:true and answered in one piece
    return;
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (buf + value).split('\n');
    buf = lines.pop() ?? '';
    yield* lines;
  }
}

/** Gemma's request: the rules, the talk so far (its memory is small: the last 8 lines), the question. */
export function gemmaArgs(messages: Msg[], image: string | null) {
  const talk = messages.filter((m) => m.role !== 'system');
  return {
    system: messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n'),
    turns: talk.slice(-9, -1).map((m) => ({ role: m.role, text: m.content })),
    ask: talk[talk.length - 1]?.content ?? '',
    image: image ? image.slice(image.indexOf(',') + 1) : '',
  };
}

const PATIENCE = 20_000; // a cloud that says nothing for this long hands over to the next

export async function* answer(route: Route, messages: Msg[], image: string | null, signal: AbortSignal, mark?: { thinkingOnly: boolean }): AsyncGenerator<string> {
  if (!('url' in route)) return yield* native('gemma', gemmaArgs(messages, image), signal);
  const quiet = new AbortController();
  const timer = setTimeout(() => quiet.abort(new Error('slow')), PATIENCE);
  const both = AbortSignal.any([signal, quiet.signal]);
  const body = JSON.stringify({ ...route.body, stream: true });
  let spoke = false;
  let thinking = '';
  try {
    // A custom address goes through the app's own code: no CORS, no CSP, and
    // plain http to this phone works. The plugin only sends the key to the
    // address the user set up (allowCustom) or to a known AI service.
    if (route.custom) await allowCustom(route.url);
    for await (const line of route.custom || NO_CORS.test(route.url)
      ? native('cloud', { url: route.url, key: route.key, body }, both)
      : web(route.url, route.key, body, both)) {
      const { content, reasoning } = sseParts(line);
      if (reasoning) {
        clearTimeout(timer);
        thinking += reasoning;
      }
      if (!content) continue;
      clearTimeout(timer);
      spoke = true;
      thinking = ''; // the real answer started; the thinking was not for you
      yield content;
    }
  } finally {
    clearTimeout(timer);
  }
  if (!spoke && thinking) { if (mark) mark.thinkingOnly = true; yield thinking; } // it only ever thought out loud: use that, don't go silent
  if (!spoke && !thinking) throw new Error('empty');
}

/** An error's own words. Android's plugins reject with an object that isn't an Error: String() of it says nothing. */
export const errorText = (e: unknown): string => String((e as Error)?.message ?? e);

/** Why it didn't answer, in words that say what to do. */
export function why(name: string, e: unknown, key?: string): string {
  const m = errorText(e);
  const status = m.match(/^(\d{3})(?::\s*([\s\S]*))?$/);
  const detail = status?.[2] ? ` It said: ${status[2]}` : '';
  if (m === 'empty')
    return `${name} answered with nothing. The model may not support chat, pictures or streaming the way Ultron asks — check the model name, or try another model.`;
  if (status && (/^40[13]$/.test(status[1]) || (name === 'Google' && status[1] === '400')))
    return key === ''
      ? `${name} refused without a key (${status[1]}). Add its API key in Settings, AI and keys, Custom provider.${detail}`
      : `${name} didn’t accept the key (${status[1]}). Copy it again, or make a new one. A brand-new key can take a minute to start working.${detail}`;
  if (status?.[1] === '404')
    return `${name} couldn’t find that model or address (404). Check the model name and the API address, letter for letter.${detail}`;
  if (status && /^4(00|29)$/.test(status[1]) && /^(Claude|OpenAI)$/.test(name))
    return `${name} refused. Check that you have enough credits there, then try again.${detail}`;
  if (status?.[1] === '402') return `${name} says this key is out of credit.${detail}`;
  if (status?.[1] === '429') return `${name}’s limit is used up for now. Try again later, or add another key.${detail}`;
  if (status && /^4\d\d$/.test(status[1])) return `${name} didn’t understand the request (${status[1]}).${detail}`;
  if ((status && /^5\d\d$/.test(status[1])) || /slow|Timeout/i.test(m)) return `${name} is busy right now. Try again in a moment.${detail}`;
  if (/fetch|network|UnknownHost|Connect|Socket|Cleartext|not permitted/i.test(m))
    return `${name} can’t be reached. If it runs on this phone, check that app is running and the address and port are right; otherwise check your internet.`;
  return m.startsWith(name) ? m : `${name} didn’t answer (${m}).`;
}

/** Try a new key with a tiny question. Returns '' when it works, else what to do. */
export async function tryKey(link: PhoneLink, p: Provider, key: string): Promise<string> {
  const ask = [{ role: 'user', content: 'Say OK.' }];
  const [route] = routes({ ...link, cloudOn: false, cloudKey: '', nvidia: '', openrouter: '', google: '', claude: '', openai: '', [p]: key, off: [], paid: FREE.includes(p) ? '' : (p as Paid) }, {}, ask, null, false, { max_tokens: 8 });
  try {
    for await (const _ of answer(route, ask, null, AbortSignal.timeout(25_000))) break;
    return '';
  } catch (e) {
    // The free limit or a busy moment: the key itself is fine.
    return /^(429|5\d\d)(:|$)/.test((e as Error).message) ? '' : why(CLOUDS[p].name, e, key);
  }
}

/** Try the custom provider with a tiny real chat, the same shape answers use
 * (temperature, token limit, the Anthropic/OpenAI special case). Nothing is
 * saved here: the caller saves only when this says it works. */
export async function tryCustom(name: string, base: string, key: string, model: string): Promise<{ reply: string; thinkingOnly: boolean }> {
  const problem = customProblem(base, model);
  if (problem) throw new Error(problem);
  const ask = [{ role: 'user', content: 'Say OK.' }];
  const body: Record<string, unknown> = { model: model.trim(), messages: ask, temperature: 0.6, max_tokens: 256 };
  if (/^https:\/\/api\.(anthropic|openai)\.com\//.test(base.trim())) {
    delete body.temperature;
    delete body.max_tokens;
    body.max_completion_tokens = 256;
  }
  const route: Route = { name: name.trim() || 'Your AI', url: chatUrl(base), key: key.trim(), body, custom: true };
  let reply = '';
  const mark = { thinkingOnly: false };
  try {
    for await (const delta of answer(route, ask, null, AbortSignal.timeout(25_000), mark)) {
      reply += delta;
      if (reply.length > 80) break;
    }
  } catch (e) {
    throw new Error(why(route.name, e, route.key));
  }
  return { reply: reply.trim(), thinkingOnly: mark.thinkingOnly };
}

// ---------------------------------------------------------------------- gemma
export type GemmaState = { state: 'none' | 'loading' | 'waiting' | 'checking' | 'ready' | 'failed'; done: number; lowMemory: boolean };
export const gemmaState = (): Promise<GemmaState> =>
  invoke<GemmaState>('plugin:ultronbrain|gemmastatus').catch(() => ({ state: 'none', done: 0, lowMemory: false }) as GemmaState);
/** Load Gemma before you ask, when it is the one that will answer. */
export async function warmGemma(link: PhoneLink): Promise<void> {
  const g = await gemmaState();
  if (g.state !== 'ready' || g.lowMemory) return;
  if (link.gemmaFirst || !navigator.onLine || !cloudNames(link).length) await invoke('plugin:ultronbrain|gemmawarm').catch(() => undefined);
}
export const gemmaGet = (): Promise<void> => invoke('plugin:ultronbrain|gemmaget');
export const gemmaDelete = (): Promise<void> => invoke('plugin:ultronbrain|gemmadelete');
export const openKeyPage = (page: Provider | 'star' | 'problem' | 'releases' | 'privacy' | 'credits'): Promise<void> => invoke('plugin:ultronbrain|open', { page });
/** The UPI QR code, into the phone's gallery. */
export async function saveQr(): Promise<void> {
  const bytes = new Uint8Array(await (await fetch('/support/upi.png')).arrayBuffer());
  await invoke('plugin:ultronbrain|saveqr', { png: btoa(String.fromCharCode(...bytes)) });
}
export const pasteKey = async (): Promise<string> => (await invoke<{ text?: string }>('plugin:ultronbrain|paste')).text ?? '';
