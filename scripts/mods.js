// The mods of this repository, as the marketplace lists them, and the type declarations Claude Code writes into each

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @typedef {{ name: string; dir: string }} Mod
 */

/**
 * Every mod .claude-plugin/marketplace.json lists, in its order
 *
 * @returns {Mod[]}
 */
export function listMods() {
  const file = join(ROOT, '.claude-plugin', 'marketplace.json');
  /** @type {{ plugins: { name: string; source: string }[] }} */
  const marketplace = JSON.parse(readFileSync(file, 'utf8'));

  return marketplace.plugins.map(plugin => ({ name: plugin.name, dir: resolve(ROOT, plugin.source) }));
}

/**
 * A mod's path relative to the repository, as the commands in the hints spell it
 *
 * @param {Mod} mod
 * @returns {string}
 */
export function pathOf(mod) {
  return `./${relative(ROOT, mod.dir).split('\\').join('/')}`;
}

/**
 * The declarations live in <mod>/.claude-plugin/types/, and <mod>/tsconfig.json extends the tsconfig.json there.
 * Claude Code writes both when an interactive session loads the mod; nothing else does
 *
 * @param {Mod[]} mods
 * @returns {Mod[]} The mods that lack either
 */
export function withoutTypes(mods) {
  return mods.filter(
    mod =>
      !existsSync(join(mod.dir, 'tsconfig.json')) ||
      !existsSync(join(mod.dir, '.claude-plugin', 'types', 'tsconfig.json')),
  );
}

/**
 * The Claude Code version that wrote a mod's declarations, from the first line of the API file
 *
 * @param {Mod} mod
 * @returns {string | undefined}
 */
export function typesVersion(mod) {
  const file = join(mod.dir, '.claude-plugin', 'types', 'claude-code', 'index.d.ts');
  if (!existsSync(file)) {
    return undefined;
  }

  return /^\/\/ Written by Claude Code (\S+?)\.?$/m.exec(readFileSync(file, 'utf8').slice(0, 200))?.[1];
}

/**
 * How to have Claude Code write the declarations of the given mods
 *
 * @param {Mod[]} mods
 * @returns {string}
 */
export function typesHint(mods) {
  const dirs = mods.map(mod => `--plugin-dir ${pathOf(mod)}`).join(' ');

  return [
    `Claude Code has not written the type declarations of ${mods.map(mod => mod.name).join(', ')} yet.`,
    'Start an interactive session with the mods loaded once, from the repository root, and quit it again:',
    '',
    `  claude ${dirs}`,
  ].join('\n');
}
