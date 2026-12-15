export interface Notifier {
  /** One plain-text line to the people on call. Never throws. */
  send(text: string): Promise<'ok' | 'failed'>;
}
