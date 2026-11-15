import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import apiExtractorPlugin from '@api-extractor-tools/eslint-plugin';

/** Evaluation infrastructure is private and must never enter the published package graph. */
const EVAL_IMPORTS = ['**/evals', '**/evals/**'];

const TARGETS = ['claude', 'codex', 'cursor', 'gemini', 'kiro', 'open-plugins', 'vercel'];

/**
 * Forbid cross-host imports inside `src/targets/<X>/` from any sibling `src/targets/<Y>/`. Each
 * host's module describes that host alone; shared infrastructure lives directly under
 * `src/targets/` or above it. Keeping hosts independent is what lets one host's rules change (or
 * a host be split out) without touching the others.
 *
 * `no-restricted-imports` matches the literal import string, not resolved paths. Inside
 * `targets/<X>/...`, a cross-host import is spelled either `../<sibling>` / `../<sibling>/...`
 * or, from deeper files, as a longer relative path that ends in `targets/<sibling>/...`.
 */
const perTargetIsolation = TARGETS.map((target) => {
  const forbiddenSiblings = TARGETS.filter((t) => t !== target);
  return {
    files: [`src/targets/${target}/**/*.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...EVAL_IMPORTS,
            ...forbiddenSiblings.flatMap((sibling) => [
              `../${sibling}`,
              `../${sibling}/**`,
              `../../**/targets/${sibling}`,
              `../../**/targets/${sibling}/**`,
            ]),
          ],
        },
      ],
    },
  };
});

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-plusplus': 'off',
      // Allow bracket notation for index-signature properties, which
      // noPropertyAccessFromIndexSignature in tsconfig.base.json requires. Without this override
      // the stylistic-type-checked preset's dot-notation rule would conflict with the compiler.
      '@typescript-eslint/dot-notation': ['error', { allowIndexSignaturePropertyAccess: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: EVAL_IMPORTS }] },
  },
  ...perTargetIsolation,
  /**
   * API Extractor authoring-time feedback for the package barrel. Release tags live on the
   * declarations the barrel re-exports; the `check:api-report` gate (API Extractor against the
   * committed report) backstops the rollup, so a forgotten tag on a newly public symbol fails CI.
   */
  {
    files: ['src/index.ts', 'src/findings.ts'],
    plugins: apiExtractorPlugin.configs.recommended.plugins,
    rules: {
      ...apiExtractorPlugin.configs.recommended.rules,
      /**
       * `package-documentation` resolves the package entry point from `package.json`, which
       * points into `dist/`, so it cannot map the compiled entry back to `src/index.ts` and
       * false-positives on the `@packageDocumentation` comment API Extractor itself requires.
       */
      '@api-extractor-tools/package-documentation': 'off',
    },
  },
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/*.config.mjs', '**/*.config.ts'],
  },
  prettier,
);
