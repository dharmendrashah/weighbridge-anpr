import type { Note } from './guidance.js';

/**
 * The terminal has a fixed height and Ink cannot erase rows that scrolled off it, so the
 * dashboard must always be shorter than the terminal. Every region has a known height; the
 * messages and the events share what is left.
 */
export const HEADER_ROWS = 3;
export const TOP_ROWS = 7;
export const GUARDS_ROWS = 3;
export const FOOTER_ROWS = 4;
const PERFORMANCE_FULL = 6;
const PERFORMANCE_COMPACT = 5;
/** The events box is a title, the rows, and a border. */
const EVENTS_CHROME = 3;
/** The messages box is the rows and a border. */
const MESSAGES_CHROME = 2;
/** A terminal this tall gets the full performance block. */
const TALL = 40;

export interface Layout {
  readonly compactPerformance: boolean;
  readonly shown: readonly Note[];
  readonly hidden: number;
  readonly eventRows: number;
}

export function layoutFor(rows: number, notes: readonly Note[]): Layout {
  const compactPerformance = rows < TALL;
  const fixed =
    HEADER_ROWS +
    TOP_ROWS +
    GUARDS_ROWS +
    FOOTER_ROWS +
    (compactPerformance ? PERFORMANCE_COMPACT : PERFORMANCE_FULL);
  // one row stays free: a frame as tall as the terminal makes Ink clear the whole screen
  const free = rows - 1 - fixed;
  const minEventRows = 1;
  let shown = notes;
  let hidden = 0;
  const noteRows = (n: number): number => (n === 0 ? 0 : n + MESSAGES_CHROME);
  const room = free - EVENTS_CHROME - minEventRows;
  const fit = Math.max(0, room - MESSAGES_CHROME);
  if (notes.length > fit) {
    // the last visible row says how many more there are
    const keep = Math.max(0, fit - 1);
    shown = notes.slice(0, keep);
    hidden = notes.length - keep;
  }
  const used = noteRows(shown.length + (hidden > 0 ? 1 : 0));
  return {
    compactPerformance,
    shown,
    hidden,
    eventRows: Math.max(minEventRows, free - used - EVENTS_CHROME),
  };
}
