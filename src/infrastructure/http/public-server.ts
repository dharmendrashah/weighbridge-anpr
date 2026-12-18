import { timingSafeEqual } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { CycleCoordinator } from '../../application/cycle-coordinator.js';
import type { Logger } from '../../application/ports/logger.js';
import { readBackendId, readBackendNumber } from '../../domain/anpr-record.js';
import { createVehicleNumber, normaliseVehicleKey } from '../../domain/vehicle-number.js';
import { createJsonApp, invalidRequest } from './json-app.js';
import {
  classifyMessage,
  unconfirmedRequestSchema,
  vehiclePassSchema,
  vehicleRequestSchema,
} from './schemas.js';

export interface PublicServerDeps {
  readonly coordinator: Pick<
    CycleCoordinator,
    'submitVehicle' | 'reportWeighment' | 'isShuttingDown'
  >;
  readonly logger: Logger;
  readonly anprToken: string;
  readonly vehiclePassAllowFrom: readonly string[];
  /** The application's pino instance, so the request log uses the same redaction. Tests pass `undefined`. */
  readonly pino?: FastifyBaseLogger;
  readonly metrics?: { http(route: string, status: number): void };
}

/** Reasons only ordered waiting gives (15 R2): they come with a `reason` in the body. */
const QUEUE_REASONS = new Set<string>([
  'waiting_turn',
  'bridge_busy',
  'handover',
  'side_change',
  'middle_high',
  'exit_end_high',
  'skipped',
  'queue_full',
  'sensors_unreadable',
]);
/** The camera keeps retrying on 503 as well as on 409. */
const UNAVAILABLE_REASONS = new Set<string>(['queue_full', 'sensors_unreadable']);

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bareIp(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice('::ffff:'.length) : ip;
}

export function createPublicServer(d: PublicServerDeps): FastifyInstance {
  const app = createJsonApp(d.pino);

  app.addHook('onRequest', (request, reply, done) => {
    if (request.method === 'POST' && d.coordinator.isShuttingDown()) {
      void reply.code(503).send({ error: 'shutting_down' });
      return;
    }
    done();
  });

  app.addHook('onResponse', (request, reply, done) => {
    d.metrics?.http(request.routeOptions.url ?? 'unmatched', reply.statusCode);
    done();
  });

  const requireToken = (request: FastifyRequest, reply: FastifyReply, done: () => void): void => {
    const header = request.headers.authorization ?? '';
    const match = /^Bearer (.+)$/.exec(header);
    if (match?.[1] === undefined || !sameToken(match[1], d.anprToken)) {
      void reply.code(401).send({ error: 'unauthorized' });
      return;
    }
    done();
  };

  const requireAllowedSource = (
    request: FastifyRequest,
    reply: FastifyReply,
    done: () => void,
  ): void => {
    if (d.vehiclePassAllowFrom.length > 0 && !d.vehiclePassAllowFrom.includes(bareIp(request.ip))) {
      d.logger.warn('vehicle_pass_forbidden', { ip: request.ip });
      void reply.code(403).send({ error: 'forbidden' });
      return;
    }
    done();
  };

  app.get('/health', () => ({ status: 'ok' }));

  app.post('/api/v1/vehicles', { onRequest: requireToken }, async (request, reply) => {
    const body = vehicleRequestSchema.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const number = createVehicleNumber(body.data.vehicleNumber);
    if (number === null) return invalidRequest(reply);

    const record = {
      backendId: readBackendId(body.data.backendId),
      vehicleNumber: readBackendNumber(body.data.backendVehicleNumber),
    };
    const result = await d.coordinator.submitVehicle(number, body.data.side, record);
    switch (result.status) {
      case 'accepted':
        return reply.code(202).send({ cycleId: result.cycleId });
      case 'rejected': {
        const queued = result.position !== undefined || QUEUE_REASONS.has(result.reason);
        if (!queued) return reply.code(409).send({ error: 'not_available' });
        const status = UNAVAILABLE_REASONS.has(result.reason) ? 503 : 409;
        return reply.code(status).send({
          error: 'not_available',
          reason: result.reason,
          ...(result.position !== undefined && { position: result.position }),
        });
      }
      case 'shutting_down':
        return reply.code(503).send({ error: 'shutting_down' });
    }
  });

  app.post('/api/v1/unconfirmed', { onRequest: requireToken }, (request, reply) => {
    const body = unconfirmedRequestSchema.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const number = createVehicleNumber(body.data.vehicleNumber);
    if (number === null) return invalidRequest(reply);
    d.logger.info('anpr_unconfirmed', {
      vehicleNumber: number.display,
      side: body.data.side,
      result: body.data.result,
    });
    return reply.code(202).send({ status: 'noted' });
  });

  app.post('/vehicle-pass', { onRequest: requireAllowedSource }, async (request, reply) => {
    d.logger.info('vehicle_pass_received', { ip: request.ip, body: request.body });
    const body = vehiclePassSchema.safeParse(request.body);
    if (!body.success) return invalidRequest(reply);
    const kind = classifyMessage(body.data.message);
    if (kind === null) return invalidRequest(reply);

    const raw = body.data.data?.vehicleNo;
    const key = raw === undefined || raw === null ? null : normaliseVehicleKey(raw);
    if (kind === 'pass' && key === null) return invalidRequest(reply);

    const { weight, backendId, cycleId, reason } = body.data.data ?? {};
    const result = await d.coordinator.reportWeighment({
      kind,
      key,
      cycleId: cycleId ?? null,
      details: {
        ...(raw !== undefined && raw !== null && { vehicleNo: String(raw) }),
        ...(weight !== undefined && { weight }),
        ...(backendId !== undefined && { backendId }),
        ...(reason !== undefined && reason !== null && { reason }),
      },
    });
    switch (result) {
      case 'matched':
      case 'late_pass':
        return reply.code(200).send({ status: 'ok' });
      case 'unmatched':
        return reply.code(409).send({ error: 'no_matching_cycle' });
      case 'shutting_down':
        return reply.code(503).send({ error: 'shutting_down' });
    }
  });

  return app;
}
