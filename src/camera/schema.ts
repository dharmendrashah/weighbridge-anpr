import { z } from 'zod';
import { CAMERA_NAMES } from './shots.js';

const posInt = z.number().int().positive();

function isTimeZone(name: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

const camerasSchema = z
  .strictObject({
    enabled: z.boolean(),
    cameras: z
      .partialRecord(
        z.enum(CAMERA_NAMES),
        z.strictObject({
          url: z.string().refine((u) => u.startsWith('rtsp://'), 'must start with rtsp://'),
        }),
      )
      .default({}),
    /** `auto` tries the Jetson hardware decoder (GStreamer) and falls back to ffmpeg for that shot. */
    engine: z.enum(['auto', 'gst', 'ffmpeg']).default('auto'),
    skipFrames: z.number().int().min(0).default(8),
    captureTimeoutMs: posInt.default(10_000),
    minFrameBytes: posInt.default(1_000_000),
    spoolMaxMb: posInt.default(15_360),
    spoolMaxHours: posInt.default(72),
    /** Pictures go to this bucket. Missing: they stay in the spool. */
    gcs: z
      .strictObject({
        bucket: z.string().min(1),
        /** Path of the service-account key file inside the container, for example `/app/config/gcs-key.json`. */
        keyFile: z.string().min(1),
        prefix: z
          .string()
          .regex(/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/, 'letters, digits, - and _ only')
          .default('vehicle-cycles'),
      })
      .optional(),
    /** The calendar date in the object name is the date in this zone. */
    timeZone: z
      .string()
      .refine(isTimeZone, 'not a time zone name such as Asia/Muscat')
      .default('Asia/Muscat'),
    uploadConcurrency: posInt.default(4),
    /** Where the picture names are posted once a cycle is done. Needs `gcs`. */
    backend: z
      .strictObject({ url: z.url({ protocol: /^https?$/ }), token: z.string().min(1) })
      .optional(),
  })
  .refine((c) => c.backend === undefined || c.gcs !== undefined, {
    path: ['backend'],
    error: 'needs cameras.gcs (the names it posts are the uploaded pictures)',
  });

const whatsappSchema = z.strictObject({
  gatewayUrl: z.url({ protocol: /^https?$/ }),
  contentSid: z.string().min(1),
  phoneNumbers: z.array(z.string()).min(1),
  timeoutMs: posInt.default(10_000),
});

export type CameraSettings = z.infer<typeof camerasSchema> & {
  readonly ledgerPath: string;
  readonly weighbridgeId: string;
  /** The controller's `watchman.whatsapp` block, if it has one. */
  readonly whatsapp: z.infer<typeof whatsappSchema> | null;
};

export type Settings =
  | { readonly kind: 'off' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'on'; readonly config: CameraSettings };

const URL_PASSWORD = /(:\/\/[^:/@\s]+:)[^@/\s]+@/g;

/** Hides the password of any rtsp or http address in a piece of text. */
export function maskSecrets(text: string): string {
  return text.replace(URL_PASSWORD, '$1***@');
}

export function cameraHost(url: string): string {
  return new URL(url).hostname;
}

function ledgerOf(root: unknown): { enabled: boolean; path: string } {
  const ledger = (root as { ledger?: unknown } | null)?.ledger;
  const o =
    typeof ledger === 'object' && ledger !== null ? (ledger as Record<string, unknown>) : {};
  return {
    enabled: o.enabled === true,
    path: typeof o.path === 'string' ? o.path : '/app/data/ledger',
  };
}

/** Reads only the `cameras` key of config.json (and where the ledger is). Never throws. */
export function readCameraSettings(root: unknown): Settings {
  const raw = (root as { cameras?: unknown } | null)?.cameras;
  const enabled = (raw as { enabled?: unknown } | null | undefined)?.enabled;
  if (raw === undefined || enabled === false) return { kind: 'off' };
  const parsed = camerasSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `cameras.${i.path.join('.')}: ${i.message}`);
    return { kind: 'error', message: maskSecrets(issues.join('; ')) };
  }
  const ledger = ledgerOf(root);
  if (!ledger.enabled) {
    return {
      kind: 'error',
      message: 'cameras needs ledger.enabled: true (the events come from the ledger)',
    };
  }
  const top = root as { weighbridgeId?: unknown; watchman?: { whatsapp?: unknown } | null } | null;
  const whatsapp = whatsappSchema.safeParse(top?.watchman?.whatsapp);
  const weighbridgeId = typeof top?.weighbridgeId === 'string' ? top.weighbridgeId : 'WB';
  return {
    kind: 'on',
    config: {
      ...parsed.data,
      ledgerPath: ledger.path,
      weighbridgeId,
      whatsapp: whatsapp.success ? whatsapp.data : null,
    },
  };
}
