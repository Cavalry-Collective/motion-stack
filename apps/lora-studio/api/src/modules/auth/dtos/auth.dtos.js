import { z } from "zod";

export const loginSchema = z.object({ password: z.string().min(1) }).strict();

// The same floor as a changed password (settings.dtos.js changePasswordSchema).
export const setupSchema = z.object({ password: z.string().min(8) }).strict();

// A 6-digit code or a recovery code, as typed: the domain strips spaces and dashes.
const code = z.string().trim().min(1).max(32);

export const signInCodeSchema = z.object({ code, trustDevice: z.boolean().default(false) }).strict();

export const enrolmentConfirmSchema = z.object({ code }).strict();

/** Settings actions that change two-step sign-in ask for both factors again. */
export const reauthenticationSchema = z.object({ password: z.string().min(1), code }).strict();
