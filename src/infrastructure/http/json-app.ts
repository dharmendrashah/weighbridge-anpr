import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply } from 'fastify';

const BODY_LIMIT = 16 * 1024;

export const invalidRequest = (reply: FastifyReply): FastifyReply =>
  reply.code(400).send({ error: 'invalid_request' });

/**
 * A Fastify app with the one error shape of 05-api-contracts: JSON bodies whatever
 * the content type says, a 16 KiB limit, `{error}` for every failure.
 */
export function createJsonApp(pino?: FastifyBaseLogger): FastifyInstance {
  const app: FastifyInstance = Fastify({
    ...(pino ? { loggerInstance: pino } : { logger: false }),
    bodyLimit: BODY_LIMIT,
  });

  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'string' }, (_request, body, done) => {
    if (body === '') {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(Object.assign(new Error('invalid json'), { statusCode: 400 }), undefined);
    }
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      void invalidRequest(reply);
      return;
    }
    request.log.error({ err: error }, 'unhandled_error');
    void reply.code(500).send({ error: 'internal' });
  });
  app.setNotFoundHandler((_request, reply) => {
    void reply.code(404).send({ error: 'not_found' });
  });

  return app;
}
