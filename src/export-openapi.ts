/**
 * Writes openapi.json without a database or Redis: `pnpm openapi`.
 * CI publishes the file; vsla-mobile and vsla-web generate their typed clients from it.
 */
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { buildOpenApi } from './openapi.js';

// Placeholders so config validation passes; nothing connects in preview mode.
process.env.DATABASE_URL ??= 'postgres://openapi@localhost/openapi';
process.env.JWT_SECRET ??= 'x'.repeat(32);
process.env.PII_KEY ??= Buffer.alloc(32).toString('base64');
const { AppModule } = await import('./app.module.js');

const app = await NestFactory.create(AppModule, { preview: true, logger: false });
const doc = buildOpenApi(app);
writeFileSync(process.argv[2] ?? 'openapi.json', `${JSON.stringify(doc, null, 2)}\n`);
await app.close();
console.log(`wrote ${Object.keys(doc.paths).length} paths`);
