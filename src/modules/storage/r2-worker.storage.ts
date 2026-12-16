import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { FILE_CATEGORIES, type FileCategory, type StoragePort } from './storage.port.js';

/**
 * Talks to your existing upload-r2-assets Worker: PUT/DELETE /<key> with `Authorization: Bearer <AUTH_SECRET>`,
 * public GET /<key>. Keys never use the Worker's `private/` prefix: nothing personal goes to R2.
 */
@Injectable()
export class R2WorkerStorage implements StoragePort {
	constructor(private readonly config: ConfigService<Env, true>) {}

	private get base(): string {
		const url = this.config.get('R2_WORKER_URL', { infer: true });
		if (!url) throw new ServiceUnavailableException('file storage is not configured');
		return url.replace(/\/+$/, '');
	}

	key(category: FileCategory, tenantCode: string, name: string): string {
		if (!FILE_CATEGORIES.includes(category)) throw new Error(`category ${category} is not allowed in R2`);
		if (!/^[\w.-]{1,200}$/.test(name)) throw new Error('file name must be letters, digits, dot, dash or underscore');
		return `${this.config.get('R2_KEY_PREFIX')}/${tenantCode.toLowerCase()}/${category}/${name}`;
	}

	async put(
		category: FileCategory,
		tenantCode: string,
		name: string,
		body: Uint8Array | ReadableStream,
		contentType: string,
	): Promise<string> {
		const key = this.key(category, tenantCode, name);
		const res = await fetch(`${this.base}/${key}`, {
			method: 'PUT',
			headers: { Authorization: `Bearer ${this.config.get('R2_WORKER_SECRET', { infer: true }) ?? ''}`, 'Content-Type': contentType },
			body: body as BodyInit,
			...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
		} as RequestInit);
		if (!res.ok) throw new ServiceUnavailableException(`upload failed with ${res.status}`);
		return key;
	}

	publicUrl(key: string): string {
		return `${this.base}/${key}`;
	}

	async delete(key: string): Promise<void> {
		const res = await fetch(`${this.base}/${key}`, {
			method: 'DELETE',
			headers: { Authorization: `Bearer ${this.config.get('R2_WORKER_SECRET', { infer: true }) ?? ''}` },
		});
		if (!res.ok && res.status !== 404) throw new ServiceUnavailableException(`delete failed with ${res.status}`);
	}
}
