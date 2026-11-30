/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * ESLint configuration for homebridge-myleviton (flat config).
 * TypeScript files are linted with type information from tsconfig.test.json.
 */
const globals = require('globals')
const tsParser = require('@typescript-eslint/parser')
const tsPlugin = require('@typescript-eslint/eslint-plugin')

const typeCheckedRules = tsPlugin.configs['flat/recommended-type-checked-only']
  .find(config => config.name === 'typescript-eslint/recommended-type-checked-only').rules

module.exports = [
  {
    // Global ignores
    ignores: [
      'node_modules/**',
      'coverage/**',
      'dist/**',
      'probes/output/**',
      '*.config.js', // Don't lint config files
    ],
  },
  {
    // JavaScript files
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.jest,
        // Test globals used across test files
        Service: 'writable',
        Characteristic: 'writable',
        Accessory: 'writable',
        mockAccessory: 'writable',
      },
    },
    rules: {
      // Error prevention
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-undef': 'error',
      'no-redeclare': 'error',

      // Best practices
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'no-throw-literal': 'error',
      'no-return-await': 'error',

      // Code quality
      'no-console': 'off',
      'curly': ['error', 'all'],
      'max-depth': ['warn', 4],
      'max-params': ['warn', 5],

      // Style
      'semi': ['error', 'never'],
      'quotes': ['error', 'single', { avoidEscape: true, allowTemplateLiterals: true }],
      'comma-dangle': ['error', 'always-multiline'],
    },
  },
  {
    // TypeScript files
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parser: tsParser,
      parserOptions: {
        // Covers src and tests, so type-aware rules work in both.
        project: './tsconfig.test.json',
        tsconfigRootDir: __dirname,
      },
      globals: {
        ...globals.node,
        ...globals.jest,
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      // Type-aware rules: floating promises, unsafe any, misused promises, and more.
      ...typeCheckedRules,
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],

      // TypeScript-specific rules
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',

      // Standard rules
      'no-var': 'error',
      'prefer-const': 'error',
      'curly': ['error', 'all'],
      'semi': ['error', 'never'],
      'quotes': ['error', 'single', { avoidEscape: true, allowTemplateLiterals: true }],
      'comma-dangle': ['error', 'always-multiline'],
    },
  },
  {
    // The probes are plain JavaScript checked by TypeScript (// @ts-check, see probes/tsconfig.json),
    // so they get the same type-aware rules as the TypeScript sources.
    files: ['probes/**/*.mjs', 'probes/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      parser: tsParser,
      parserOptions: {
        project: './probes/tsconfig.json',
        tsconfigRootDir: __dirname,
      },
      globals: {
        ...globals.node,
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      ...typeCheckedRules,
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'eqeqeq': ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      'curly': ['error', 'all'],
      'semi': ['error', 'never'],
      'quotes': ['error', 'single', { avoidEscape: true, allowTemplateLiterals: true }],
      'comma-dangle': ['error', 'always-multiline'],
    },
  },
  {
    files: ['probes/**/*.mjs'],
    languageOptions: { sourceType: 'module' },
  },
  {
    files: ['probes/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
  },
  {
    // Jest mocks and require() are typed `any`, so these rules would flag
    // almost every mock. Tests still type-check under strict tsc, and every
    // other type-aware rule (floating promises and so on) still applies.
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
]
