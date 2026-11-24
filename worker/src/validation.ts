import { z } from 'zod';

// Shared rules. Registration, own-username changes and admin edits must reject the same inputs with the same messages.
export const usernameSchema = z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/, 'must be 3-24 letters, digits or underscores');
