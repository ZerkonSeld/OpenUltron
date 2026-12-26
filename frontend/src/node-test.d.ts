// This frontend has no @types/node; acl.test.ts reads source files from
// disk under vitest, so declare just the Node bits it uses.
declare const __dirname: string;

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: string): string;
  export function readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean }[];
}

declare module 'node:path' {
  export function join(...parts: string[]): string;
}
