import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations and `prisma studio` use DIRECT_URL when it's set, DATABASE_URL otherwise.
// On Supabase, DATABASE_URL (the running API, read by node-postgres) and DIRECT_URL
// (this CLI's own engine) are the same session-pooler address with each tool's TLS
// parameters: see docs/supabase.md.
const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) throw new Error('Set DATABASE_URL (and DIRECT_URL for a hosted database): see .env.example');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: { url },
});
