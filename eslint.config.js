import js from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

import { listMods, typesHint, withoutTypes } from './scripts/mods.js';

// The type-aware rules read each mod through its tsconfig.json, which needs the declarations Claude Code writes
const missing = withoutTypes(listMods());
if (missing.length > 0) {
  throw new Error(typesHint(missing));
}

export default defineConfig(
  globalIgnores(['**/.claude-plugin/types/']),

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },

  {
    plugins: { '@stylistic': stylistic },
    rules: {
      // Every statement and every member of a multi-line type ends with a semicolon. Prettier writes them too;
      // these rules report a missing one where Prettier has not run
      '@stylistic/semi': ['error', 'always'],
      '@stylistic/member-delimiter-style': 'error',

      curly: 'error',
      eqeqeq: 'error',
      'no-implicit-coercion': 'error',
      'object-shorthand': 'error',

      // A type-only import must say so: at run time the engine's 'claude-code' module only has the values
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // The engine's API changes between releases and marks what it replaces. A warning, as moving to the
      // replacement may need a higher "engines" minimum in the mod's plugin.json
      '@typescript-eslint/no-deprecated': 'warn',

      // Matching each async hook passed to on() against every event the engine's types declare takes minutes per
      // file, so promises passed as arguments go unchecked; JSX handlers, properties and returns are still checked
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false } }],
    },
  },

  {
    // The repository's own tooling runs in Node and belongs to no mod's tsconfig.json
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
);
