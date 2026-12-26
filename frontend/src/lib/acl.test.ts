import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Tauri refuses any plugin command that build.rs did not declare ("Command
// plugin:ultronbrain|customhost not allowed by ACL" on the phone). This test
// keeps every registration surface in step: commands the frontend invokes,
// @Command functions in Kotlin, the ACL declared in build.rs, the
// "<plugin>:default" grants in capabilities/default.json (without one, every
// command of that plugin is ACL-denied even if build.rs is right), and the
// Rust side in lib.rs (Builder::new + register_android_plugin + .plugin(...);
// a plugin missing or mistyped there never loads, and desktop CI never
// compiles the cfg(android) registration).

const root = join(__dirname, '..', '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** Commands declared for each plugin in android/src-tauri/build.rs. */
function acl(): Map<string, Set<string>> {
  const rs = readFileSync(join(root, 'android/src-tauri/build.rs'), 'utf8');
  const out = new Map<string, Set<string>>();
  for (const m of rs.matchAll(/\.plugin\(\s*"(\w+)",\s*plugin\((?:&\[([\s\S]*?)\]|&\[([^\]]*)\])\)/g)) {
    const names = [...(m[2] ?? m[3] ?? '').matchAll(/"(\w+)"/g)].map((x) => x[1]);
    out.set(m[1], new Set(names));
  }
  return out;
}

/** @Command functions in each Kotlin plugin. */
function kotlin(): Map<string, Set<string>> {
  const dir = join(root, 'android/src-tauri/gen/android/app/src/main/java/com/ultron/phone');
  const pluginOf: Record<string, string> = {
    VoicePlugin: 'ultronvoice',
    BrainPlugin: 'ultronbrain',
    PilotPlugin: 'ultronpilot',
    CommandPlugin: 'ultroncommand',
    UpdatePlugin: 'ultronupdate',
  };
  const out = new Map<string, Set<string>>();
  for (const [file, plugin] of Object.entries(pluginOf)) {
    const kt = readFileSync(join(dir, `${file}.kt`), 'utf8');
    out.set(plugin, new Set([...kt.matchAll(/@Command\s*\n\s*fun (\w+)/g)].map((m) => m[1])));
  }
  return out;
}

/** Plugin commands the frontend invokes, literal and dynamic. */
function invoked(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (plugin: string, command: string) => {
    if (!out.has(plugin)) out.set(plugin, new Set());
    out.get(plugin)!.add(command);
  };
  for (const file of sources(join(root, 'frontend/src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/plugin:(\w+)\|(\w+)/g)) add(m[1], m[2]);
    // brain.ts native('cloud' | 'gemma', ...) -> plugin:ultronbrain|<command>
    for (const m of text.matchAll(/\bnative\('(\w+)'/g)) add('ultronbrain', m[1]);
    // teach.ts invoke(`plugin:ultronpilot|${task.do}`) for do: 'learn' | 'replay'
    // ('list' and 'unlearn' are handled before that call, never invoked as-is)
    for (const m of text.matchAll(/\{ do: '(\w+)'(?: \| '(\w+)')+; name/g)) {
      add('ultronpilot', m[1]);
      if (m[2]) add('ultronpilot', m[2]);
    }
  }
  return out;
}

/** Kotlin plugin class per plugin name (inverse of the map in kotlin()). */
const kotlinClass: Record<string, string> = {
  ultronvoice: 'VoicePlugin',
  ultronbrain: 'BrainPlugin',
  ultronpilot: 'PilotPlugin',
  ultroncommand: 'CommandPlugin',
  ultronupdate: 'UpdatePlugin',
};

/** capabilities/default.json: which windows get which permission grants. */
function capabilities(): { windows: string[]; permissions: string[] } {
  const raw = readFileSync(join(root, 'android/src-tauri/capabilities/default.json'), 'utf8');
  const json = JSON.parse(raw) as { windows?: string[]; permissions?: string[] };
  return { windows: json.windows ?? [], permissions: json.permissions ?? [] };
}

/**
 * Rust registration in android/src-tauri/src/lib.rs: one fn per plugin doing
 * Builder::new("<plugin>") + register_android_plugin(pkg, "<Class>"), and
 * run() attaching each fn with .plugin(<fn>()).
 */
function rustPlugins(): { builders: Map<string, { fn: string; registeredClass: string | null }>; attached: string[] } {
  const rs = readFileSync(join(root, 'android/src-tauri/src/lib.rs'), 'utf8');
  const builders = new Map<string, { fn: string; registeredClass: string | null }>();
  for (const m of rs.matchAll(/fn (\w+)<R: Runtime>\(\)[^{]*\{([\s\S]*?)\n\}/g)) {
    const builder = /Builder::new\("(\w+)"\)/.exec(m[2]);
    if (!builder) continue;
    const registered = /register_android_plugin\(\s*"com\.ultron\.phone"\s*,\s*"(\w+)"\s*\)/.exec(m[2]);
    builders.set(builder[1], { fn: m[1], registeredClass: registered?.[1] ?? null });
  }
  const run = /pub fn run\(\) \{([\s\S]*?)\n\}/.exec(rs)?.[1] ?? '';
  const attached = [...run.matchAll(/\.plugin\((\w+)\(\)\)/g)].map((m) => m[1]);
  return { builders, attached };
}

/** Templated plugin invokes (`plugin:x|${...}`) found in the frontend. */
function templatedInvokes(): string[] {
  const out: string[] = [];
  for (const file of sources(join(root, 'frontend/src'))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/plugin:(\w+)\|\$\{([^}]+)\}/g)) out.push(`${m[1]}|\${${m[2]}}`);
  }
  return out.sort();
}

describe('plugin ACL (build.rs) covers every command', () => {
  it('declares exactly the Kotlin @Command set per plugin', () => {
    const declared = acl();
    for (const [plugin, commands] of kotlin()) {
      expect([...(declared.get(plugin) ?? [])].sort(), plugin).toEqual([...commands].sort());
    }
  });

  it('allows every command the frontend invokes', () => {
    const declared = acl();
    for (const [plugin, commands] of invoked()) {
      for (const command of commands) {
        expect(declared.get(plugin)?.has(command), `${plugin}|${command}`).toBe(true);
      }
    }
  });

  it('grants "<plugin>:default" to the main window for every plugin', () => {
    const { windows, permissions } = capabilities();
    expect(windows).toContain('main');
    for (const plugin of acl().keys()) {
      expect(permissions, `${plugin}:default`).toContain(`${plugin}:default`);
    }
    // No stale or mistyped grant for a plugin build.rs does not declare.
    for (const permission of permissions) {
      if (permission.startsWith('core:')) continue;
      expect(acl().has(permission.replace(/:default$/, '')), permission).toBe(true);
    }
  });

  it('registers every plugin in Rust lib.rs and attaches it in run()', () => {
    const { builders, attached } = rustPlugins();
    expect([...builders.keys()].sort()).toEqual([...acl().keys()].sort());
    for (const [plugin, { fn, registeredClass }] of builders) {
      expect(registeredClass, `${plugin} register_android_plugin class`).toBe(kotlinClass[plugin]);
      expect(attached, `${plugin} .plugin(${fn}())`).toContain(fn);
    }
    expect(attached.length).toBe(builders.size);
  });

  it('expands every templated plugin invoke (no unexpanded dynamic command)', () => {
    // invoked() expands exactly these two dynamic call sites by hand:
    // brain.ts native('cloud' | 'gemma') and teach.ts task.do learn/replay.
    // A new templated invoke must be expanded there, or its command could be
    // missing from the ACL and only fail on the phone.
    expect(templatedInvokes()).toEqual(['ultronbrain|${command}', 'ultronpilot|${task.do}']);
  });
});
