// ESLint: catches likely bugs. Formatting is Prettier's job, not ESLint's.
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import { reactRefresh } from 'eslint-plugin-react-refresh';
import globals from 'globals';

export default defineConfig([
  globalIgnores(['**/dist/', 'node_modules/']),
  js.configs.recommended,

  // Server, engine, scripts and tests run in Node.
  {
    files: ['**/*.js'],
    languageOptions: { globals: globals.node },
  },

  // The accessibility test renders the app in jsdom, so it sees browser globals too.
  {
    files: ['test/a11y.test.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },

  // The web app runs in the browser and uses React.
  {
    files: ['web/**/*.{js,jsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite()],
  },
]);
