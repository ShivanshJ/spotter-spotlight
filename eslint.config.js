import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'
import noCommentsInFunctions from './eslint-rules/no-comments-in-functions.js'

const spotterPlugin = { rules: { 'no-comments-in-functions': noCommentsInFunctions } }

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'packages', '.vitest', '**/__fixtures__/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { spotter: spotterPlugin },
    rules: {
      'spotter/no-comments-in-functions': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': 'error',
      eqeqeq: 'error',
      'max-params': ['error', 3],
    },
  },
  {
    // Code the chat-agent plan replaces or rewrites; each task removes its files from this list.
    files: [
      'src/proxy/answer.ts',
      'src/proxy/llm-client.ts',
      'src/cli/analyze/page-inspect.ts',
      'src/cli/dev/http-proxy.ts',
      'src/cli/dev/server.ts',
      'src/cli/llm/setup.ts',
      'src/cli/report/data.ts',
      'src/cli/report/html.ts',
    ],
    rules: { 'max-params': 'off' },
  },
  {
    files: ['src/cli/**/*.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['src/**/*.test.ts', 'src/test-helpers/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'spotter/no-comments-in-functions': 'off',
      'no-console': 'off',
    },
  },
)
