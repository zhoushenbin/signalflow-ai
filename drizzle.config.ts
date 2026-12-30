import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/core/storage/postgres/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/signalflow',
  },
  strict: true,
  verbose: true,
});
