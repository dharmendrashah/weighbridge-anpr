import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AdamConnection } from '../../src/infrastructure/adam/adam-connection.js';
import { AdamSensors } from '../../src/infrastructure/adam/adam-sensors.js';
import { FakeAdamServer } from '../fakes/adam-server.js';

let server: FakeAdamServer;
let link: AdamConnection;

const connect = (port = server.port, timeoutMs = 300) =>
  new AdamConnection({ host: '127.0.0.1', port, unitId: 1, timeoutMs });

beforeEach(async () => {
  server = await FakeAdamServer.start();
  link = connect();
});
afterEach(async () => {
  link.destroy();
  await server.stop();
});

describe('AdamConnection (real Modbus TCP)', () => {
  it('reads a range of discrete inputs in one request', async () => {
    server.inputs.set(0, true);
    server.inputs.set(2, true);
    expect(await link.readDiscreteInputs(0, 3)).toEqual([true, false, true]);
  });

  it('writes a coil ON then OFF', async () => {
    await link.writeCoil(16, true);
    await link.writeCoil(16, false);
    expect(server.writes).toEqual([
      { address: 16, on: true },
      { address: 16, on: false },
    ]);
  });

  it('shares one connection between requests', async () => {
    await Promise.all([
      link.readDiscreteInputs(0, 3),
      link.writeCoil(16, true),
      link.readDiscreteInputs(0, 3),
    ]);
    expect(server.connections).toBe(1);
  });

  it('a timeout rejects and destroys the socket; the next request reconnects', async () => {
    await link.readDiscreteInputs(0, 1);
    server.hang = true;
    await expect(link.readDiscreteInputs(0, 1)).rejects.toThrow(/timed out/);
    server.hang = false;
    expect(await link.readDiscreteInputs(0, 1)).toEqual([false]);
    await new Promise((r) => setTimeout(r, 50));
    expect(server.connections).toBe(1);
  });

  it('connect failure rejects, then works once the module is back', async () => {
    const port = server.port;
    await server.stop();
    await expect(link.readDiscreteInputs(0, 1)).rejects.toThrow();
    server = await FakeAdamServer.start(port);
    expect(await link.readDiscreteInputs(0, 1)).toEqual([false]);
  });

  it('a server that drops the socket does not crash the process', async () => {
    await link.readDiscreteInputs(0, 1);
    await server.stop();
    await expect(link.readDiscreteInputs(0, 1)).rejects.toThrow();
  });

  it('destroy cancels a request that is waiting for an answer', async () => {
    await link.readDiscreteInputs(0, 1);
    server.hang = true;
    const pending = link.readDiscreteInputs(0, 1, 5000);
    await new Promise((r) => setTimeout(r, 50));
    link.destroy();
    await expect(pending).rejects.toThrow();
  });

  it('AdamSensors maps S1/S2/S3 from one snapshot', async () => {
    server.inputs.set(1, true);
    server.inputs.set(2, true);
    const sensors = new AdamSensors(link, 1, [2, 0]);
    expect(await sensors.read()).toEqual({ middle: 'high', ends: ['high', 'low'] });
  });

  it('AdamSensors reports unknown, never low, when the read fails', async () => {
    const sensors = new AdamSensors(link, 1, [2, 0]);
    server.hang = true;
    expect(await sensors.read()).toEqual({ middle: 'unknown', ends: ['unknown', 'unknown'] });
  });
});
