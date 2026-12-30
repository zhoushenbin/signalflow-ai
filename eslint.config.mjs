import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlatCompat } from '@eslint/eslintrc';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const restrictedFrameworkAndLayerImports = {
  paths: [
    {
      name: 'next',
      message: 'src/core and src/worker must remain framework-agnostic (no next imports).',
    },
    {
      name: 'react',
      message: 'src/core and src/worker must remain framework-agnostic (no react imports).',
    },
    {
      name: 'react-dom',
      message: 'src/core and src/worker must remain framework-agnostic (no react-dom imports).',
    },
  ],
  patterns: [
    {
      group: ['next/*', 'react/*', 'react-dom/*'],
      message: 'src/core and src/worker must remain framework-agnostic.',
    },
    {
      group: ['@/app', '@/app/*', '@/app/**'],
      message: 'src/core and src/worker must not import from src/app.',
    },
    {
      group: ['@/components', '@/components/*', '@/components/**'],
      message: 'src/core and src/worker must not import from src/components.',
    },
    {
      group: ['@/lib', '@/lib/*', '@/lib/**'],
      message: 'src/core and src/worker must not import from src/lib.',
    },
    {
      group: [
        '**/app/**',
        '**/components/**',
        '**/lib/**',
        '../**/app',
        '../**/components',
        '../**/lib',
        '../app',
        '../app/**',
        '../components',
        '../components/**',
        '../lib',
        '../lib/**',
        '../../app',
        '../../app/**',
        '../../components',
        '../../components/**',
        '../../lib',
        '../../lib/**',
        '../../../app',
        '../../../app/**',
        '../../../components',
        '../../../components/**',
        '../../../lib',
        '../../../lib/**',
      ],
      message: 'src/core and src/worker must not import from app, components, or lib via relative paths.',
    },
    {
      group: [
        '@electric-sql/pglite',
        '@electric-sql/pglite/*',
        'drizzle-orm/pglite',
        'drizzle-orm/pglite/*',
      ],
      message: 'PGlite is dev/test-only and must never be imported anywhere under src/.',
    },
  ],
};

const eslintConfig = [
  {
    ignores: [
      '.next/**',
      'out/**',
      'drizzle/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'artifacts/**',
      'portfolio-media/**',
      'next-env.d.ts',
    ],
  },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    files: ['src/**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@electric-sql/pglite',
                '@electric-sql/pglite/*',
                'drizzle-orm/pglite',
                'drizzle-orm/pglite/*',
              ],
              message: 'PGlite is dev/test-only and must never be imported anywhere under src/.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/core/**/*.{ts,tsx,js,jsx,mjs,cjs}', 'src/worker/**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    rules: {
      'no-restricted-imports': ['error', restrictedFrameworkAndLayerImports],
    },
  },
];

export default eslintConfig;
