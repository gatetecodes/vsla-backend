import { uuidv7 } from 'uuidv7';

/** Server-created rows use UUIDv7 too, so every id in the system sorts by creation time. */
export const newId = (): string => uuidv7();
