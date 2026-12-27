/** Pilot on the phone: PilotService.kt reads the screen and taps; this hands it the request and the AIs to ask. */
import { invoke } from '@tauri-apps/api/core';
import { allowCustom, errorText, pcKeys, routes, skippedCustomNotice } from './brain';
import type { PhoneLink } from './phone';

/** old: Android 10 or earlier. off: not allowed yet in Android's Accessibility settings. */
export const pilotState = (): Promise<'old' | 'off' | 'ready'> =>
  invoke<{ state: 'old' | 'off' | 'ready' }>('plugin:ultronpilot|state').then((r) => r.state, () => 'old');
export const allowPilot = () => invoke('plugin:ultronpilot|allow').catch(() => undefined);

/** The clouds that may drive, in your order. Gemma is too slow for it, so it never does. */
export const pilotRoutes = (link: PhoneLink, pc = pcKeys()) =>
  routes(link, pc, [], null, false, { temperature: 0, max_tokens: 400 }, true).flatMap((r) =>
    'url' in r ? [{ url: r.url, key: r.key, body: JSON.stringify(r.body), custom: !!r.custom }] : [],
  );

/** Does the request; resolves to what Ultron says at the end. */
export async function fly(request: string, link: PhoneLink, signal: AbortSignal): Promise<string> {
  const pc = pcKeys();
  const ways = pilotRoutes(link, pc);
  // Custom on but not set up: Pilot drives with another AI, and its report
  // says so instead of looking like the private/local service drove.
  const skipped = skippedCustomNotice(link, pc, routes(link, pc, [], null, false, {}, true).map((r) => r.name), true);
  if (!ways.length) return 'Pilot needs an AI key, or your custom provider switched on. Add one in Settings, AI and keys.';
  // The app's own code only sends a key to the custom address the user set up.
  for (const w of ways) if (w.custom) await allowCustom(w.url).catch(() => undefined);
  const halt = () => void invoke('plugin:ultronpilot|halt').catch(() => undefined);
  signal.addEventListener('abort', halt);
  try {
    const said = (await invoke<{ said: string }>('plugin:ultronpilot|fly', { request, routes: ways })).said;
    return skipped ? `${skipped} ${said}` : said;
  } catch (e) {
    return errorText(e) === 'off' ? 'Pilot is switched off in Android’s Accessibility settings.' : 'Pilot couldn’t start. Check your AI key in Settings.';
  } finally {
    signal.removeEventListener('abort', halt);
  }
}
