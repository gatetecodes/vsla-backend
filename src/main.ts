import { StandardSchemaValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.js';
import { setupOpenApi } from './openapi.js';

async function bootstrap() {
	const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
	const config = app.get(ConfigService<Env, true>);

	app.useBodyParser('json', { limit: '2mb' });
	app.useGlobalPipes(new StandardSchemaValidationPipe());
	app.enableCors({ origin: config.get('CORS_ORIGINS'), credentials: false });
	app.enableShutdownHooks();
	app.set('trust proxy', 1);
	setupOpenApi(app);

	await app.listen(config.get('PORT'));
}

await bootstrap();
