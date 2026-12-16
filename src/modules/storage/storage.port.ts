/**
 * Files that hold no personal data: audio packs, app assets, tenant branding.
 * R2 has no African location, so anything personal stays in Rwanda (statements render on demand, exports stream).
 */
export const FILE_CATEGORIES = ['audio', 'assets', 'branding'] as const;
export type FileCategory = (typeof FILE_CATEGORIES)[number];

export interface StoragePort {
	put(category: FileCategory, tenantCode: string, name: string, body: Uint8Array | ReadableStream, contentType: string): Promise<string>;
	publicUrl(key: string): string;
	delete(key: string): Promise<void>;
}

export const STORAGE_PORT = Symbol('STORAGE_PORT');
