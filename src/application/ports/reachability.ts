/** Resolves true when the device accepts a connection. Never rejects, never sends data. */
export type Reachable = () => Promise<boolean>;
