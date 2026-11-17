import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';

const noUnusedVars = [
  'error',
  { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
];

export default [
  {
    ignores: ['**/node_modules/**', '**/dist/**', 'server/data/**', 'docs/**'],
  },

  js.configs.recommended,

  // ---- Server + shared: Node + ESM ---------------------------------------
  {
    files: ['server/**/*.js', 'shared/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': noUnusedVars,
    },
  },

  // ---- Per-seat JSON columns change only through updateParticipant -------
  // (server/src/lib/participantUpdate.js): one transaction from read to
  // write, so two requests from one seat never overwrite each other.
  {
    files: ['server/src/**/*.js'],
    ignores: ['server/src/lib/participantUpdate.js', 'server/src/db/index.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...['Literal[value', 'TemplateElement[value.raw'].map((node) => ({
          selector: `${node}=/UPDATE\\s+participants\\b[\\s\\S]*\\b(completed_checkpoints|captured_values|checkpoint_log|section_times|hints_taken|revealed_solutions|answers|answer_meta|grades|name_log)\\s*=/i]`,
          message:
            'Change per-seat JSON columns with updateParticipant() (server/src/lib/participantUpdate.js).',
        })),
      ],
    },
  },

  // ---- Client: browser + React + JSX ------------------------------------
  {
    files: ['client/src/**/*.{js,jsx}'],
    plugins: { react, 'react-hooks': reactHooks },
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      // __APP_VERSION__ is injected by Vite's `define` (client/vite.config.js).
      globals: { ...globals.browser, __APP_VERSION__: 'readonly' },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    settings: { react: { version: '18.3' } },
    rules: {
      ...react.configs.flat.recommended.rules,
      // eslint-plugin-react-hooks 7's `recommended` set adds the React Compiler
      // rules; this app does not use the compiler, so keep the two classic
      // rules it was linted with before the upgrade.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // The automatic JSX runtime means React need not be in scope.
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      // Apostrophes in user-facing copy are intentional, not markup bugs.
      'react/no-unescaped-entities': 'off',
      'no-unused-vars': noUnusedVars,
    },
  },

  // ---- Client unit tests run under node:test ----------------------------
  {
    files: ['client/tests/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': noUnusedVars,
    },
  },

  // ---- Config files + repo scripts run under Node -----------------------
  {
    files: ['**/*.config.js', 'eslint.config.js', 'scripts/**/*.js', 'server/scripts/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  // ---- k6 load scripts (load/README.md): k6's own runtime ---------------
  {
    files: ['load/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly', open: 'readonly' },
    },
    rules: { 'no-unused-vars': noUnusedVars },
  },

  // Disable stylistic rules that Prettier owns.
  prettier,
];
