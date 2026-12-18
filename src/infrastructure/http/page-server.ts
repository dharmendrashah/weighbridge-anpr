import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { renderDayPage } from '../../checker/page.js';
import { renderPicturePage } from '../../checker/picture.js';
import { dayReport, localDay, reportCsv } from '../../checker/report.js';
import { buildDay, parseEvents } from '../../checker/visits.js';

/** The read-only page listens here. `deploy/docker-compose.yml` publishes the same number. */
export const PAGE_PORT = 8090;

export interface PageServerDeps {
  /** Null means no login at all. */
  readonly token: string | null;
  readonly readText: () => Promise<string>;
  readonly now: () => Date;
  readonly timeZone: string;
  readonly weighbridgeId: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const isDay = (value: string): boolean => {
  const time = Date.parse(`${value}T00:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(time) &&
    new Date(time).toISOString().startsWith(value)
  );
};
const shiftDay = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

function passwordOf(header: string | undefined): string | null {
  if (header === undefined || !header.startsWith('Basic ')) return null;
  const decoded = Buffer.from(header.slice('Basic '.length), 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon < 0 ? null : decoded.slice(colon + 1);
}

function sameToken(given: string | null, expected: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Three read-only routes, behind a password when a token is set (the user name is ignored): the day as a table, as a picture, and as a CSV. */
export function createPageServer(d: PageServerDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  const token = d.token;
  if (token !== null) {
    app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
      if (sameToken(passwordOf(request.headers.authorization), token)) return;
      await reply
        .code(401)
        .header('WWW-Authenticate', 'Basic realm="Weighbridge report", charset="UTF-8"')
        .send('Password required');
    });
  }
  app.setErrorHandler(async (_error, _request, reply) => {
    await reply.code(500).type('text/plain').send('The report could not be read.');
  });

  const dayOf = (query: unknown): string | null => {
    const asked = (query as { day?: unknown }).day;
    if (asked === undefined) return localDay(d.now().toISOString(), d.timeZone);
    return typeof asked === 'string' && isDay(asked) ? asked : null;
  };
  const load = async (day: string) => {
    const { visits, orphans, outages } = buildDay(parseEvents(await d.readText()).events);
    return dayReport({
      visits,
      orphans,
      outages,
      day,
      timeZone: d.timeZone,
      weighbridgeId: d.weighbridgeId,
    });
  };

  const send = (reply: FastifyReply, html: string) =>
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      .type('text/html; charset=utf-8')
      .send(html);
  const neighbours = (day: string) => ({
    prev: shiftDay(day, -1),
    next: day < localDay(d.now().toISOString(), d.timeZone) ? shiftDay(day, 1) : null,
  });

  app.get('/picture', async (request, reply) => {
    const day = dayOf(request.query);
    if (day === null)
      return reply.code(400).type('text/plain').send('day must look like 2026-12-16');
    return send(reply, renderPicturePage(await load(day), neighbours(day), d.now()));
  });

  app.get('/', async (request, reply) => {
    const day = dayOf(request.query);
    if (day === null)
      return reply.code(400).type('text/plain').send('day must look like 2026-12-16');
    const asked = (request.query as { only?: unknown }).only;
    const only = asked === 'different' || asked === 'missed' ? asked : null;
    return send(reply, renderDayPage(await load(day), { only, ...neighbours(day) }));
  });

  app.get('/report.csv', async (request, reply) => {
    const day = dayOf(request.query);
    if (day === null)
      return reply.code(400).type('text/plain').send('day must look like 2026-12-16');
    const report = await load(day);
    return reply
      .header('Cache-Control', 'no-store')
      .header('Content-Disposition', `attachment; filename="${d.weighbridgeId}-${day}.csv"`)
      .type('text/csv; charset=utf-8')
      .send(reportCsv(report));
  });

  return app;
}
