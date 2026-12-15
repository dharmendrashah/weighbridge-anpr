import { chmod, rm } from 'node:fs/promises';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import type { ZodType } from 'zod';
import {
  API_VERSION,
  cycleBody,
  guardsBody,
  holdBody,
  callNextBody,
  ledBody,
  skipBody,
  OPERATOR_PATTERN,
  sideBody,
  type AdminErrorCode,
} from '../../admin-contract/index.js';
import type { CycleCoordinator, OperatorResult } from '../../application/cycle-coordinator.js';
import type { Metrics } from '../../application/metrics.js';
import type { OperatorService } from '../../application/operator-service.js';
import type { StatusService } from '../../application/status-service.js';
import { createJsonApp, invalidRequest } from '../http/json-app.js';
import type { EventRing } from '../logging/event-ring.js';

export interface AdminServerDeps {
  readonly operator: OperatorService;
  readonly status: StatusService;
  readonly metrics: Metrics;
  readonly ring: EventRing;
  readonly coordinator: Pick<CycleCoordinator, 'isShuttingDown'>;
  readonly pino?: FastifyBaseLogger;
  /** Server budget for a request that drives hardware. */
  readonly hardwareBudgetMs?: number;
}

const DEFAULT_HARDWARE_BUDGET_MS = 15_000;

declare module 'fastify' {
  interface FastifyRequest {
    operator: string;
  }
}

function withBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('admin action exceeded its budget'));
    }, ms);
  });
  return Promise.race([work, budget]).finally(() => {
    clearTimeout(timer);
  });
}

const HTTP_STATUS: Record<AdminErrorCode, number> = {
  invalid_request: 400,
  stale_cycle: 409,
  no_active_cycle: 409,
  not_allowed_in_state: 409,
  admitting: 409,
  stale_entry: 409,
  no_waiting: 409,
  middle_high: 409,
  shutting_down: 503,
  internal: 500,
};

function reject(reply: FastifyReply, code: AdminErrorCode): FastifyReply {
  return reply.code(HTTP_STATUS[code]).send({ error: code });
}

function answer(reply: FastifyReply, result: OperatorResult): FastifyReply {
  return result.ok ? reply.send({ ok: true }) : reject(reply, result.error);
}

/** The operator API (13-operator-tui §4). Served on a Unix socket, never on the LAN. */
export function createAdminServer(d: AdminServerDeps): FastifyInstance {
  const app = createJsonApp(d.pino);
  const budgetMs = d.hardwareBudgetMs ?? DEFAULT_HARDWARE_BUDGET_MS;

  app.decorateRequest('operator', '');
  app.addHook('onRequest', (request, reply, done) => {
    if (request.method !== 'POST') {
      done();
      return;
    }
    if (d.coordinator.isShuttingDown()) {
      void reject(reply, 'shutting_down');
      return;
    }
    const header = request.headers['x-operator'];
    if (typeof header !== 'string' || !OPERATOR_PATTERN.test(header)) {
      void invalidRequest(reply);
      return;
    }
    request.operator = header;
    done();
  });

  /** Parses the body with a shared schema, or answers 400. */
  const body = <T>(schema: ZodType<T>, raw: unknown, reply: FastifyReply): T | null => {
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    void invalidRequest(reply);
    return null;
  };

  app.get('/admin/status', async () => ({
    apiVersion: API_VERSION,
    ...(await d.status.snapshot()),
  }));
  app.get('/admin/stats', () => d.metrics.stats());
  app.get('/admin/events', (request) => {
    const q = request.query as Record<string, string | undefined>;
    const after = Number.parseInt(q.after ?? '0', 10);
    const limit = Number.parseInt(q.limit ?? '200', 10);
    return d.ring.since(
      Number.isFinite(after) && after > 0 ? after : 0,
      Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 500) : 200,
    );
  });

  app.post('/admin/barrier/open', async (request, reply) => {
    const input = body(sideBody, request.body, reply);
    if (input === null) return reply;
    return withBudget(d.operator.openBarrier(request.operator, input.side), budgetMs);
  });
  app.post('/admin/barrier/open-both', (request) =>
    withBudget(d.operator.openBoth(request.operator), budgetMs),
  );
  app.post('/admin/relays/off', (request) => d.operator.forceRelaysOff(request.operator));
  app.post('/admin/cycle/reset', async (request, reply) => {
    const input = body(cycleBody, request.body, reply);
    if (input === null) return reply;
    return answer(
      reply,
      await withBudget(d.operator.resetCycle(request.operator, input.cycleId), budgetMs),
    );
  });
  app.post('/admin/cycle/force-finish', (request, reply) => {
    const input = body(cycleBody, request.body, reply);
    if (input === null) return reply;
    return answer(reply, d.operator.forceFinish(request.operator, input.cycleId));
  });
  app.post('/admin/admission/hold', (request, reply) => {
    const input = body(holdBody, request.body, reply);
    if (input === null) return reply;
    return d.operator.setHeld(request.operator, input.held);
  });
  app.post('/admin/guards/reset', (request, reply) => {
    const input = body(guardsBody, request.body, reply);
    if (input === null) return reply;
    return d.operator.clearGuards(request.operator, input);
  });
  app.post('/admin/queue/skip', async (request, reply) => {
    const input = body(skipBody, request.body, reply);
    if (input === null) return reply;
    return answer(
      reply,
      await withBudget(d.operator.skip(request.operator, input.plate, input.side), budgetMs),
    );
  });
  app.post('/admin/queue/call-next', async (request, reply) => {
    const input = body(callNextBody, request.body, reply);
    if (input === null) return reply;
    return answer(
      reply,
      await withBudget(d.operator.callNext(request.operator, input.force), budgetMs),
    );
  });
  app.post('/admin/led', async (request, reply) => {
    const input = body(ledBody, request.body, reply);
    if (input === null) return reply;
    return withBudget(d.operator.writeLed(request.operator, input.side, input.text), budgetMs);
  });
  app.post('/admin/audio', async (request, reply) => {
    const input = body(sideBody, request.body, reply);
    if (input === null) return reply;
    return withBudget(d.operator.playAudio(request.operator, input.side), budgetMs);
  });
  app.post('/admin/emergency', (request) =>
    withBudget(d.operator.emergency(request.operator), budgetMs),
  );

  return app;
}

/** Binds the admin API to a Unix socket, replacing a stale socket file left by a crash. */
export async function listenOnSocket(app: FastifyInstance, path: string): Promise<void> {
  await rm(path, { force: true });
  await app.listen({ path });
  await chmod(path, 0o600);
}
