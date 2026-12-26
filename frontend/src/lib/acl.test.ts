import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Tauri refuses any plugin command that build.rs did not declare ("Command
// plugin:ultronbrain|customhost not allowed by ACL" on the phone). This test
// keeps the three lists in step: commands the frontend invokes, @Command
// functions in Kotlin, and the ACL declared in build.rs.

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
});
