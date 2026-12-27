import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], reply: (_c: string, _a: Record<string, unknown>): unknown => undefined }));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class { onmessage = (_: unknown) => {}; },
  invoke: async (c: string, a: Record<string, unknown>) => (native.calls.push([c, a]), native.reply(c, a)),
}));

import { answer, chatUrl, copyPcKeys, customProblem, forgetPaidPcKeys, gemmaArgs, keyOwner, pcKeys, routes, skippedCustomNotice, sseText, tryCustom, tryKey, warmGemma, why, type Route } from './brain';
import { loadLink } from './phone';

const NV = `nvapi-${'a'.repeat(40)}`;
const OR = `sk-or-v1-${'b'.repeat(40)}`;
const GO = `AQ.${'c'.repeat(40)}`;
const CL = `sk-ant-api03-${'e'.repeat(40)}`;
const OA = `sk-proj-${'f'.repeat(40)}`;
const link = { ...loadLink(), cloudKey: '' };
const ask = [
  { role: 'system', content: 'rules' },
  { role: 'user', content: 'What is this?' },
];
const names = (r: Route[]) => r.map((x) => x.name);
type Out = { onData: { onmessage: (m: unknown) => void } };
const sse = (t: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}`;
const all = async (r: Route, s = new AbortController().signal) => {
  let out = '';
  for await (const t of answer(r, ask, null, s)) out += t;
  return out;
};

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  native.calls = [];
  native.reply = () => undefined;
});
afterEach(() => vi.unstubAllGlobals());

describe('which brain answers', () => {
  it('uses the PC’s keys, but your own key wins', () => {
    const r = routes({ ...link, nvidia: NV }, { nvidia: 'pc-nv', openrouter: 'pc-or' }, ask, null, false);
    expect([...new Set(names(r))]).toEqual(['NVIDIA', 'OpenRouter']);
    expect([...new Set(r.map((x) => 'key' in x && x.key))]).toEqual([NV, 'pc-or']);
  });
  it('Gemma steps in last, or first when you choose so, and alone when there is no key', () => {
    expect(names(routes({ ...link, nvidia: NV }, {}, ask, null, true))).toEqual(['NVIDIA', 'Gemma']);
    expect(names(routes({ ...link, nvidia: NV, gemmaFirst: true }, {}, ask, null, true))).toEqual(['Gemma', 'NVIDIA']);
    expect(names(routes(link, {}, ask, null, true))).toEqual(['Gemma']);
    expect(routes(link, {}, ask, null, false)).toEqual([]);
  });
  it('picks a model that can see when there is a picture', () => {
    const model = (img: string | null) => routes(link, { openrouter: OR }, ask, img, false).map((x) => 'body' in x && x.body.model)[0];
    expect(model('data:image/jpeg;base64,x')).not.toBe(model(null));
  });
});

it.each([[NV, 'nvidia'], [` ${OR}\n`, 'openrouter'], [GO, 'google'], [`AIza${'d'.repeat(35)}`, 'google'], [CL, 'claude'], [OA, 'openai'], [`sk-ant-admin01-${'e'.repeat(40)}`, null], ['sk-proj-123', null], ['hello', null], ['', null]])('knows whose key it is: %s', (k, want) =>
  expect(keyOwner(k)).toBe(want),
);

describe('the PC’s keys', () => {
  it('are copied with the pairing key, and kept when the PC has none to give', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ nvidia: NV, openrouter: '' })));
    vi.stubGlobal('fetch', f);
    await copyPcKeys('https://pc.tail1.ts.net', 'pair');
    expect(f).toHaveBeenCalledWith('https://pc.tail1.ts.net/v1/ultron/phone/keys', expect.objectContaining({ headers: { 'X-Ultron-Phone': 'pair' } }));
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 })); // an older PC
    await copyPcKeys('https://pc.tail1.ts.net', 'pair');
    expect(pcKeys().nvidia).toBe(NV);
  });

  it('keeps paid keys off the phone unless includePaid is requested, and forgets them when disabled', async () => {
    const f = vi.fn(async (u: string) =>
      new Response(
        JSON.stringify({
          nvidia: NV,
          claude: CL,
          other: { base: 'https://api.deepseek.com/v1', key: 'ds-1', model: 'm' },
          paid_available: ['claude', 'other'],
        }),
      ),
    );
    vi.stubGlobal('fetch', f);

    await copyPcKeys('https://pc.tail1.ts.net', 'pair');
    expect(f).toHaveBeenCalledWith('https://pc.tail1.ts.net/v1/ultron/phone/keys', expect.anything());
    expect(pcKeys().nvidia).toBe(NV);
    expect(pcKeys().claude).toBeUndefined();
    expect(pcKeys().other).toBeUndefined();
    expect(pcKeys().paid_available).toEqual(['claude', 'other']);

    await copyPcKeys('https://pc.tail1.ts.net', 'pair', true);
    expect(f).toHaveBeenLastCalledWith('https://pc.tail1.ts.net/v1/ultron/phone/keys?paid=1', expect.anything());
    expect(pcKeys().claude).toBe(CL);
    expect(pcKeys().other?.key).toBe('ds-1');

    forgetPaidPcKeys();
    expect(pcKeys().nvidia).toBe(NV);
    expect(pcKeys().claude).toBeUndefined();
    expect(pcKeys().other).toBeUndefined();
    expect(pcKeys().paid_available).toEqual(['claude', 'other']);
  });
});

describe('answers', () => {
  const nvidia = () => routes(link, { nvidia: NV }, ask, null, false)[0];
  it('NVIDIA goes through the app, which web pages can’t call', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    native.reply = (c, a) => {
      const { onmessage } = (a as Out).onData;
      if (c.endsWith('|cloud')) [{ text: sse('Hello ') }, { text: ': ping' }, { text: sse('sir.') }, { text: 'data: [DONE]' }, { end: true }].forEach((m) => onmessage(m));
    };
    expect(await all(nvidia())).toBe('Hello sir.');
    expect(f).not.toHaveBeenCalled();
    expect(native.calls[0][1].url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
  });
  it('OpenRouter is called directly, across split packets', async () => {
    const text = `${sse('One ')}\n\n${sse('two.')}\n\ndata: [DONE]\n\n`;
    vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
      start(c) {
        for (const part of text.match(/[\s\S]{1,17}/g)!) c.enqueue(new TextEncoder().encode(part));
        c.close();
      },
    })));
    expect(await all(routes(link, { openrouter: OR }, ask, null, false)[0])).toBe('One two.');
  });
  it('a refused key and a stop both end it', async () => {
    native.reply = (c) => { if (c.endsWith('|cloud')) throw '401'; };
    await expect(all(nvidia())).rejects.toThrow('401');
    native.reply = () => undefined; // never answers
    const c = new AbortController();
    const waiting = all(nvidia(), c.signal);
    c.abort();
    await expect(waiting).rejects.toThrow();
    expect(native.calls.some(([n]) => n.endsWith('|aistop'))).toBe(true);
  });
});

it('Gemma gets the rules, the last lines of the talk, and the picture', () => {
  const talk = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${i}` }));
  const a = gemmaArgs([ask[0], ...talk, ask[1]], 'data:image/jpeg;base64,QUJD');
  expect(a).toMatchObject({ system: 'rules', ask: 'What is this?', image: 'QUJD' });
  expect(a.turns.map((t) => t.text)).toEqual(['12', '13', '14', '15', '16', '17', '18', '19']);
});

it('Google is asked directly, with a thinking level it accepts', () => {
  const [r] = routes({ ...link, google: GO }, {}, ask, 'data:image/jpeg;base64,x', false, { max_tokens: 300 });
  expect(r).toMatchObject({ name: 'Google', key: GO, body: { reasoning_effort: 'low', max_tokens: 2000 } });
  expect(why('Google', new Error('400'))).toMatch(/didn’t accept the key/);
});

it('a paid AI never answers unless you switched that one on', () => {
  const other = { base: 'https://api.deepseek.com/v1', key: 'ds', model: 'x' };
  const all = { ...link, claude: CL, openai: OA, nvidia: NV, cloudKey: 'mine', cloudBase: 'https://api.deepseek.com/v1', cloudModel: 'x' };
  const got = (more: object) => [...new Set(names(routes({ ...all, ...more }, { claude: CL, openai: OA, openrouter: OR, other }, ask, null, true)))];
  expect(got({})).toEqual(['NVIDIA', 'OpenRouter', 'Gemma']);
  expect(got({ paid: 'claude' })).toEqual(['Claude', 'NVIDIA', 'OpenRouter', 'Gemma']);
  // The custom provider answers alone: no free cloud quietly covering for it.
  expect(got({ cloudOn: true })).toEqual(['Your AI']);
  expect(got({ paid: 'other' })).toEqual(['Your AI']); // old saved links still work
  expect(got({ off: ['nvidia'] })).toEqual(['OpenRouter', 'Gemma']);
  expect(why('OpenAI', new Error('429'))).toMatch(/enough credits/);
});

it('Claude and OpenAI never get the temperature they refuse, not even as the PC’s own choice', () => {
  const extra = { temperature: 0.6, max_tokens: 300 };
  const other = { base: 'https://api.anthropic.com/v1', key: CL, model: 'claude-haiku-5-5' };
  for (const paid of ['claude', 'openai'] as const) {
    const r = routes({ ...link, claude: CL, openai: OA, nvidia: NV, paid }, { other }, ask, null, false, extra).map((x) => 'body' in x && [x.body.temperature, x.body.max_tokens, x.body.max_completion_tokens]);
    expect(r).toEqual([[undefined, undefined, 2000], [0.6, 300, undefined]]);
  }
  const mine = routes({ ...link, nvidia: NV, cloudOn: true }, { other }, ask, null, false, extra);
  expect(mine.map((x) => 'body' in x && [x.body.temperature, x.body.max_tokens, x.body.max_completion_tokens])).toEqual([[undefined, undefined, 2000]]);
});

it('loads Gemma early only when it will be the one to answer', async () => {
  let g = { state: 'ready', done: 1, lowMemory: false };
  native.reply = (c) => (c.endsWith('|gemmastatus') ? g : undefined);
  const warmed = async (l: typeof link) => {
    native.calls = [];
    await warmGemma(l);
    return native.calls.some(([c]) => c.endsWith('|gemmawarm'));
  };
  vi.stubGlobal('navigator', { onLine: true });
  expect(await warmed(link)).toBe(true); // no key
  expect(await warmed({ ...link, nvidia: NV })).toBe(false);
  expect(await warmed({ ...link, nvidia: NV, gemmaFirst: true })).toBe(true);
  vi.stubGlobal('navigator', { onLine: false });
  expect(await warmed({ ...link, nvidia: NV })).toBe(true);
  g = { ...g, lowMemory: true };
  expect(await warmed(link)).toBe(false);
});

it('says what to do when it fails', async () => {
  expect(why('NVIDIA', new Error('401'))).toMatch(/didn’t accept the key/);
  expect(why('NVIDIA', new Error('429'))).toMatch(/limit is used up/);
  expect(why('NVIDIA', new Error('UnknownHostException'))).toMatch(/internet/);
  expect(() => sseText('data: {"error":{"message":"overloaded"}}')).toThrow('overloaded');
  native.reply = (c) => { if (c.endsWith('|cloud')) throw '403'; };
  expect(await tryKey(link, 'nvidia', NV)).toMatch(/didn’t accept/);
  native.reply = (c) => { if (c.endsWith('|cloud')) throw '429'; }; // busy, but the key is right
  expect(await tryKey(link, 'nvidia', NV)).toBe('');
});

describe('the custom provider', () => {
  const mine = { ...link, cloudName: '9Router', cloudBase: 'http://127.0.0.1:20128/v1', cloudKey: '', cloudModel: 'some/model', cloudOn: true, nvidia: NV };

  it('means one exact endpoint, however the address was typed', () => {
    expect(chatUrl('http://127.0.0.1:20128/v1')).toBe('http://127.0.0.1:20128/v1/chat/completions');
    expect(chatUrl('http://127.0.0.1:20128/v1/')).toBe('http://127.0.0.1:20128/v1/chat/completions');
    expect(chatUrl('http://127.0.0.1:20128')).toBe('http://127.0.0.1:20128/v1/chat/completions');
    expect(chatUrl('https://api.example.com/v1/chat/completions')).toBe('https://api.example.com/v1/chat/completions');
    expect(chatUrl('https://api.example.com/openai')).toBe('https://api.example.com/openai/chat/completions');
    expect(chatUrl('not an address')).toBe('');
    expect(chatUrl('ftp://example.com/v1')).toBe('');
    expect(chatUrl('https://user:pass@example.com/v1')).toBe('');
  });

  it('needs an address and a model, not a key; plain http only at home', () => {
    expect(customProblem('http://127.0.0.1:20128/v1', 'm')).toBe('');
    expect(customProblem('http://192.168.1.50:11434/v1', 'm')).toMatch(/blocks plain http/);
    expect(customProblem('http://my-pc.local:11434/v1', 'm')).toBe('');
    expect(customProblem('https://api.example.com/v1', 'm')).toBe('');
    expect(customProblem('http://api.example.com/v1', 'm')).toMatch(/unencrypted/);
    expect(customProblem('', 'm')).toMatch(/API address/);
    expect(customProblem('https://api.example.com/v1', ' ')).toMatch(/model name/);
  });

  it('answers alone when on, with its own name, and not at all when off or unfinished', () => {
    const r = routes(mine, { openrouter: OR }, ask, null, true);
    expect(names(r)).toEqual(['9Router']);
    expect(r[0]).toMatchObject({ url: 'http://127.0.0.1:20128/v1/chat/completions', key: '', custom: true, body: { model: 'some/model' } });
    expect(names(routes({ ...mine, cloudOn: false }, {}, ask, null, false))).toEqual(['NVIDIA']);
    // On but unfinished: the other brains answer instead of silence.
    expect(names(routes({ ...mine, cloudModel: '' }, {}, ask, null, true))).toEqual(['NVIDIA', 'Gemma']);
    // The PC's own service, when the phone has none of its own.
    const pc = routes({ ...mine, cloudBase: '', cloudModel: '' }, { other: { base: 'https://api.deepseek.com/v1', key: 'ds', model: 'x' } }, ask, null, false);
    expect(names(pc)).toEqual(['Your PC’s AI']);
  });

  it('names who really answered when it is on but not set up, and stays quiet otherwise', () => {
    // On and ready: it answers alone, no notice.
    expect(names(routes(mine, {}, ask, null, true))).toEqual(['9Router']);
    expect(skippedCustomNotice(mine, {}, ['9Router'])).toBe('');
    // On but unfinished: the other brain answers, and the answer says so.
    const unfinished = { ...mine, cloudModel: '' };
    expect(names(routes(unfinished, {}, ask, null, true))).toEqual(['NVIDIA', 'Gemma']);
    expect(skippedCustomNotice(unfinished, {}, ['NVIDIA'])).toMatch(
      /custom provider is on but not set up, so NVIDIA answered, not your custom provider/,
    );
    expect(skippedCustomNotice(unfinished, {}, ['Gemma'])).toMatch(/so Gemma answered/);
    // The PC's own service covering it is still the custom route: no notice.
    const pc = { other: { base: 'https://api.deepseek.com/v1', key: 'ds', model: 'x' } };
    expect(names(routes(unfinished, pc, ask, null, false))).toEqual(['Your PC’s AI']);
    expect(skippedCustomNotice(unfinished, pc, ['Your PC’s AI'])).toBe('');
    // An old saved link with paid 'other' counts as switched on too.
    expect(skippedCustomNotice({ ...unfinished, cloudOn: false, paid: 'other' as const }, {}, ['NVIDIA'])).toMatch(/NVIDIA answered/);
    // Off: another brain answering is the normal order, no notice.
    expect(skippedCustomNotice({ ...mine, cloudOn: false }, {}, ['NVIDIA'])).toBe('');
    expect(skippedCustomNotice({ ...unfinished, cloudOn: false }, {}, ['NVIDIA'])).toBe('');
  });

  it('goes through the app code, registers its address, and sends no key when there is none', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    native.reply = (c, a) => {
      if (c.endsWith('|cloud')) [{ text: sse('OK') }, { text: 'data: [DONE]' }, { end: true }].forEach((m) => (a as Out).onData.onmessage(m));
    };
    expect(await all(routes(mine, {}, ask, null, false)[0])).toBe('OK');
    expect(f).not.toHaveBeenCalled();
    expect(native.calls[0]).toEqual(['plugin:ultronbrain|customhost', { url: 'http://127.0.0.1:20128/v1/chat/completions' }]);
    expect(native.calls[1][1]).toMatchObject({ url: 'http://127.0.0.1:20128/v1/chat/completions', key: '' });
  });

  it('understands plain JSON and thinking-only answers, and never splices thinking into the reply', async () => {
    const route = routes(mine, {}, ask, null, false)[0];
    const send = (lines: string[]) => {
      native.reply = (c, a) => {
        if (c.endsWith('|cloud')) [...lines.map((text) => ({ text })), { end: true }].forEach((m) => (a as Out).onData.onmessage(m));
      };
    };
    send([JSON.stringify({ choices: [{ message: { content: 'Plain OK' } }] })]);
    expect(await all(route)).toBe('Plain OK');
    send([`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking…' } }] })}`, sse('Real answer'), 'data: [DONE]']);
    expect(await all(route)).toBe('Real answer');
    send([`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'only this' } }] })}`, 'data: [DONE]']);
    expect(await all(route)).toBe('only this');
    send(['data: [DONE]']);
    await expect(all(route)).rejects.toThrow('empty');
    expect(why('9Router', new Error('empty'))).toMatch(/answered with nothing/);
  });

  it('tells a bad key from a wrong model, with the service’s words and never the key', async () => {
    expect(why('9Router', new Error('401: invalid api key'))).toMatch(/didn’t accept the key \(401\).*invalid api key/);
    expect(why('9Router', new Error('404: model not found'))).toMatch(/couldn’t find that model or address \(404\)/);
    expect(why('9Router', new Error('ConnectException'))).toMatch(/can’t be reached.*running/);
    native.reply = (c) => { if (c.endsWith('|cloud')) throw '404: no such model'; };
    await expect(tryCustom('9Router', 'http://127.0.0.1:20128/v1', '', 'nope')).rejects.toThrow(/couldn’t find that model/);
    native.reply = (c, a) => {
      if (c.endsWith('|cloud')) [{ text: sse('OK') }, { end: true }].forEach((m) => (a as Out).onData.onmessage(m));
    };
    expect(await tryCustom('9Router', 'http://127.0.0.1:20128/v1', '', 'some/model')).toEqual({ reply: 'OK', thinkingOnly: false });
    await expect(tryCustom('', 'http://api.example.com/v1', '', 'm')).rejects.toThrow(/unencrypted/);
  });
});

it('an untouched old link is not a custom setup, and does not cover the PC’s service', () => {
  localStorage.setItem('ultron.phone', JSON.stringify({
    cloudBase: 'https://openrouter.ai/api/v1', cloudModel: 'google/gemini-2.5-flash', cloudKey: '', paid: 'other', nvidia: NV,
  }));
  const old = loadLink();
  expect(old.cloudOn).toBe(true);
  expect(old.cloudBase).toBe('');
  const pc = { other: { base: 'https://api.deepseek.com/v1', key: 'ds', model: 'x' } };
  expect(names(routes(old, pc, ask, null, false))).toEqual(['Your PC’s AI']);
  expect(names(routes(old, {}, ask, null, false))).toEqual(['NVIDIA']);
});
