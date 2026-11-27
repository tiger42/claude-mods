// Runs a check over the mods: every mod the marketplace lists, or only the ones named after the check
//
//   node scripts/each-mod.js test [mod...]       claude plugin test, which runs <mod>/tests/*.test.ts(x)
//   node scripts/each-mod.js validate [mod...]   claude plugin validate, and for the marketplace when no mod is named
//   node scripts/each-mod.js typecheck [mod...]  tsc -p <mod>, against the declarations Claude Code wrote into the mod
//
// Each mod runs even when an earlier one failed; the exit code is 1 when any did.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { listMods, pathOf, ROOT, typesHint, typesVersion, withoutTypes } from './mods.js';

/** @typedef {import('./mods.js').Mod} Mod */
/** @typedef {{ label: string; command: string; args: string[] }} Run */

const TSC = createRequire(import.meta.url).resolve('typescript/bin/tsc');

/** @type {Record<string, (mod: Mod) => Run>} */
const TASKS = {
  test: mod => ({ label: mod.name, command: 'claude', args: ['plugin', 'test', pathOf(mod)] }),
  validate: mod => ({ label: mod.name, command: 'claude', args: ['plugin', 'validate', pathOf(mod)] }),
  typecheck: mod => ({ label: mod.name, command: process.execPath, args: [TSC, '-p', pathOf(mod)] }),
};

main(process.argv.slice(2));

/** @param {string[]} argv */
function main(argv) {
  const [task, ...names] = argv;
  const toRun = task === undefined ? undefined : TASKS[task];
  if (toRun === undefined) {
    exit(`Usage: node scripts/each-mod.js <${Object.keys(TASKS).join('|')}> [mod...]`);
  }

  const all = listMods();
  const unknown = names.filter(name => !all.some(mod => mod.name === name));
  if (unknown.length > 0) {
    exit(`Not a mod of the marketplace: ${unknown.join(', ')}. It lists ${all.map(mod => mod.name).join(', ')}.`);
  }

  const mods = names.length === 0 ? all : all.filter(mod => names.includes(mod.name));
  if (task === 'typecheck') {
    const missing = withoutTypes(mods);
    if (missing.length > 0) {
      exit(typesHint(missing));
    }

    warnIfStale(mods);
  }

  /** @type {Run[]} */
  const runs = [];
  if (task === 'validate' && names.length === 0) {
    runs.push({ label: 'marketplace', command: 'claude', args: ['plugin', 'validate', '.'] });
  }
  runs.push(...mods.map(toRun));

  const failed = runs.filter(run => !succeeds(task, run));
  console.log('');
  if (failed.length > 0) {
    exit(`✗ ${task} failed: ${failed.map(run => run.label).join(', ')}`);
  }

  console.log(`✓ ${task} passed: ${runs.map(run => run.label).join(', ')}`);
}

/**
 * @param {string} task
 * @param {Run} run
 * @returns {boolean}
 */
function succeeds(task, run) {
  console.log(`\n▶ ${task} ${run.label}`);
  const result = spawnSync(run.command, run.args, { cwd: ROOT, stdio: 'inherit' });
  if (result.error !== undefined) {
    console.error(`Could not start ${run.command}: ${result.error.message}`);
  }

  return result.status === 0;
}

// Declarations an older Claude Code wrote may differ from the API the installed one runs the mods with
/** @param {Mod[]} mods */
function warnIfStale(mods) {
  const installed = /^\S+/.exec(spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout ?? '')?.[0];
  const stale = mods.filter(mod => installed !== undefined && typesVersion(mod) !== installed);
  if (stale.length === 0) {
    return;
  }

  const written = stale.map(mod => `${mod.name} (${typesVersion(mod) ?? 'unknown'})`).join(', ');
  console.warn(
    `Warning: Claude Code ${installed} is installed, but the declarations of ${written} were written by another version.`,
  );
  console.warn(`To have them written again: claude ${stale.map(mod => `--plugin-dir ${pathOf(mod)}`).join(' ')}`);
}

/** @param {string} message */
function exit(message) {
  console.error(message);
  process.exit(1);
}
