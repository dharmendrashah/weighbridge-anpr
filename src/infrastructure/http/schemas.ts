import { z } from 'zod';
import { SIDES } from '../../domain/side.js';

export const vehicleRequestSchema = z.object({
  vehicleNumber: z.string(),
  side: z.enum(SIDES),
  /** Read leniently by `readBackendId`: a bad value means "no id", never a 400. */
  backendId: z.unknown().optional(),
  backendVehicleNumber: z.unknown().optional(),
});

/** A read the backend did not confirm: no vehicle record exists, so there is nothing to start. */
export const unconfirmedRequestSchema = z.object({
  vehicleNumber: z.string(),
  side: z.enum(SIDES),
  result: z.enum(['not_found', 'error']),
});

const scalar = z.union([z.string(), z.number(), z.boolean()]);

export const vehiclePassSchema = z.object({
  message: z.string(),
  data: z
    .object({
      vehicleNo: z
        .union([z.string(), z.number().refine(Number.isSafeInteger), z.null()])
        .optional(),
      weight: scalar.optional(),
      backendId: scalar.optional(),
      reason: scalar.nullish(),
      cycleId: z.string().min(1).max(100).nullish(),
    })
    .optional(),
});

const SUCCESS_WORDS = new Set(['vehicle pass', 'pass', 'success']);
const FAILURE_WORDS = new Set(['vehicle failed', 'vehicle fail', 'failed', 'fail']);

export function classifyMessage(message: string): 'pass' | 'failed' | null {
  const word = message.trim().toLowerCase();
  if (SUCCESS_WORDS.has(word)) return 'pass';
  if (FAILURE_WORDS.has(word)) return 'failed';
  return null;
}
