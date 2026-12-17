import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const layer = (files, patterns, message) => ({
  files,
  rules: { 'no-restricted-imports': ['error', { patterns: patterns.map((group) => ({ group: [group], message })) }] },
});

export default tseslint.config(
  { ignores: ['dist', 'node_modules'] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['test/**'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
    },
  },
  { files: ['eslint.config.js'], ...tseslint.configs.disableTypeChecked },
  layer(['src/domain/**'], ['**/application/**', '**/infrastructure/**', '**/tui/**', '**/admin-contract/**', '**/service.js', 'pino', 'fastify', 'zod'], 'domain imports nothing outside domain'),
  layer(['src/application/**'], ['**/infrastructure/**', '**/tui/**', '**/admin-contract/**', '**/service.js', 'pino', 'fastify', 'zod', 'modbus-serial'], 'application imports only domain and application'),
  layer(['src/tui/**'], ['**/domain/**', '**/application/**', '**/infrastructure/**'], 'tui imports admin-contract only'),
  layer(['src/admin-contract/**'], ['**/domain/**', '**/application/**', '**/infrastructure/**', '**/tui/**'], 'admin-contract imports nothing else'),
  layer(['src/checker/**'], ['**/domain/**', '**/application/**', '**/infrastructure/**', '**/tui/**', '**/admin-contract/**', '**/service.js'], 'checker imports nothing of the controller'),
  layer(['src/camera/**'], ['**/domain/**', '**/application/**', '**/infrastructure/**', '**/tui/**', '**/admin-contract/**', '**/service.js'], 'camera imports nothing of the controller'),
  layer(['src/infrastructure/**'], ['**/tui/**', '**/service.js'], 'infrastructure never imports tui'),
);
