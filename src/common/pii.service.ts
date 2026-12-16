import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

/**
 * Encrypts personal fields (phone, date of birth, disability) before they reach the database.
 * Production swaps the env key for per-tenant data keys from OpenBao; destroying a tenant's key is its offboarding.
 */
@Injectable()
export class PiiService {
	readonly keyVersion = 1;
	private readonly key: Buffer;

	constructor(config: ConfigService<Env, true>) {
		this.key = Buffer.from(String(config.get('PII_KEY')), 'base64');
	}

	encrypt(plain: string): Buffer {
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', this.key, iv);
		const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
		return Buffer.concat([iv, cipher.getAuthTag(), body]);
	}

	decrypt(blob: Buffer): string {
		const decipher = createDecipheriv('aes-256-gcm', this.key, blob.subarray(0, 12));
		decipher.setAuthTag(blob.subarray(12, 28));
		return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString('utf8');
	}
}
