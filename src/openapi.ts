import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function buildOpenApi(app: INestApplication) {
	const config = new DocumentBuilder()
		.setTitle('VSLA API')
		.setDescription(
			'Sync, ledger and portal API for the savings-group platform. Typed clients in vsla-mobile and vsla-web are generated from this spec.',
		)
		.setVersion(process.env.npm_package_version ?? '0.1.0')
		.addBearerAuth()
		.build();
	return SwaggerModule.createDocument(app, config);
}

/** /docs for people, /openapi.json for the client generators. */
export function setupOpenApi(app: INestApplication) {
	SwaggerModule.setup('docs', app, () => buildOpenApi(app), { jsonDocumentUrl: 'openapi.json' });
}
