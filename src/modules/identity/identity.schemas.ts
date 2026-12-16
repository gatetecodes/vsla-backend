import { z } from 'zod';

export const directorySchema = z.object({
	tenantId: z.uuid(),
	name: z.string(),
	currency: z.string(),
	locales: z.array(z.string()),
	country: z.string(),
});
export const devTokenRequestSchema = z.object({ tenantCode: z.string(), userId: z.uuid(), deviceId: z.uuid().optional() });
export const devTokenResponseSchema = z.object({ accessToken: z.string() });
export const meSchema = z.object({
	user: z.object({ id: z.uuid(), name: z.string(), role: z.string() }).optional(),
	tenantId: z.uuid(),
	groupIds: z.array(z.uuid()),
});
