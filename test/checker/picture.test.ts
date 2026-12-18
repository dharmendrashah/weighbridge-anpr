import { describe, expect, it } from 'vitest';
import { dayPicture, renderPicturePage } from '../../src/checker/picture.js';
import { dayReport } from '../../src/checker/report.js';
import type { Orphan, Verdict, Visit } from '../../src/checker/visits.js';

// Asia/Muscat is UTC+4: 06:00Z is 10:00 (day), 18:00Z is 22:00 (night).
const DAY = '2026-12-16T06:00:00.000Z';
const NIGHT = '2026-12-16T18:00:00.000Z';
const visit = (verdict: Verdict, startedAt = DAY): Visit => ({
  cycleId: 'c',
  startedAt,
  side: 'LEFT',
  plate: '3422',
  expectedBackendId: 'a',
  expectedVehicleNumber: '3422YB',
  why: null,
  scannedBackendId: 'a',
  weight: '19820',
  flags: [],
  verdict,
});
const orphan = (kind: Orphan['kind'], cause = 'not_detected', ts = NIGHT): Orphan => ({
  ts,
  why: 'no_active_cycle',
  outcome: 'pass',
  vehicleNo: '8570MR',
  weight: '20220',
  backendId: 'b',
  kind,
  cause,
  flags: [],
});
const picture = (
  visits: Visit[],
  orphans: Orphan[] = [],
  outages: { from: string; to: string | null }[] = [],
) =>
  dayPicture(
    dayReport({
      visits,
      orphans,
      outages,
      day: '2026-12-16',
      timeZone: 'Asia/Muscat',
      weighbridgeId: 'WB02',
    }),
  );
const EARLY = '2026-12-17T00:30:00.000Z';
const times = (html: string, text: string) => html.split(text).length - 1;
const same = (n: number, at = DAY) => Array.from({ length: n }, () => visit('SAME', at));

describe('the picture for the daily email', () => {
  it('names the weighbridge and the day, and gives the success rate', () => {
    const html = picture([...same(4), visit('DIFFERENT')]);
    expect(html).toContain('WB02');
    expect(html).toContain('2026-12-16');
    expect(html).toContain('80%');
    expect(html).toContain('4 of 5 trucks went great');
  });

  it('shows ten little trucks: one per tenth that went well', () => {
    const html = picture([...same(3), visit('DIFFERENT')]);
    expect(/(?:🚛|🚧){10}/u.exec(html)?.[0]).toBe('🚛'.repeat(8) + '🚧'.repeat(2));
  });

  it('gives each kind of truck its colour, count and plain words', () => {
    const html = picture(
      [...same(2), visit('NOT_WEIGHED')],
      [orphan('MISSED'), orphan('NOT_ADMITTED', 'position_sensor_fault (exit_end_high)')],
    );
    for (const words of ['Great', 'Missed', 'Told to wait', 'Left early']) {
      expect(html).toContain(words);
    }
    expect(html).toContain('Missed: <b>1</b>');
    expect(html).toContain('Great: <b>2</b>');
  });

  it('shows the trucks the backend did not confirm as their own groups', () => {
    const html = picture(same(2), [
      orphan('NOT_FOUND', 'backend_not_found'),
      orphan('BACKEND_ERROR', 'backend_error'),
    ]);
    expect(html).toContain('Backend did not find: <b>1</b>');
    expect(html).toContain('Backend gave no answer: <b>1</b>');
  });

  it('shows the score without the outage hours beside the one for every truck', () => {
    const html = picture(
      same(2),
      [orphan('MISSED', 'not_detected', '2026-12-16T18:30:00.000Z')],
      [{ from: '2026-12-16T18:00:00.000Z', to: '2026-12-16T19:00:00.000Z' }],
    );
    expect(html).toContain('67%');
    expect(html).toContain('2 of 3 trucks went great');
    expect(html).toContain('Without the hours the backend could not be reached');
    expect(html).toContain('100%');
    expect(html).toContain('22:00 to 23:00');
  });

  it('shows no outage note when the backend was always reachable', () => {
    expect(picture(same(2))).not.toContain('could not be reached');
  });

  it('does not count a refused callback as a truck', () => {
    const html = picture(same(2), [orphan('REFUSED', 'late_window_expired')]);
    expect(html).toContain('2 of 2 trucks went great');
  });

  it('compares night and day, and says when there are too few trucks to compare', () => {
    const html = picture([...same(2, NIGHT), visit('DIFFERENT', NIGHT), ...same(1, DAY)]);
    expect(html).toContain('Evening (6 pm to 12 am)');
    expect(html).toContain('2 of 3 great');
    expect(html).toContain('Day');
    expect(html).toContain('1 of 1 great');
    expect(html).toContain('too few trucks');
  });

  // The site day 2026-12-16 runs from 06:00 on the 16th to 06:00 on the 17th, so 00:30Z on the 17th
  // (04:30 in Muscat) is the end of it.
  it('shows the daytime, the evening and the early morning of the next calendar day, in that order', () => {
    const html = picture([...same(2, EARLY), ...same(1, DAY), ...same(3, NIGHT)]);
    const at = [
      'Daytime (6 am to 6 pm)',
      'Evening (6 pm to 12 am)',
      'Early morning (12 am to 6 am)',
    ].map((name) => html.indexOf(name));
    expect(at.every((i) => i > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain('2 of 2 great');
    expect(html).toContain('3 of 3 great');
  });

  it('says the day runs from 6 am to 6 am the next morning', () => {
    expect(picture(same(1))).toContain('6 am to 6 am the next morning');
  });

  describe('on a day that is not over', () => {
    const forDay = (visits: Visit[], now: Date, day = '2026-12-16') =>
      dayPicture(
        dayReport({ visits, orphans: [], day, timeZone: 'Asia/Muscat', weighbridgeId: 'WB02' }),
        now,
      );
    // 06:22Z is 10:22 in Muscat: the daytime is going, the evening and the early morning are to come.
    const morning = new Date('2026-12-16T06:22:00.000Z');
    // 00:40Z on the 17th is 04:40 there: it is still the site day of the 16th, in its last hours.
    const lastHours = new Date('2026-12-17T00:40:00.000Z');

    it('says the evening and the early morning have not started yet, and shows the daytime so far', () => {
      const html = forDay(same(3, DAY), morning);
      expect(times(html, 'not started yet')).toBe(2);
      expect(html).toContain('3 of 3 great so far');
    });

    it('treats the hours after midnight as the last part of the same day', () => {
      const html = forDay([...same(3, DAY), ...same(2, NIGHT), ...same(1, EARLY)], lastHours);
      expect(html).not.toContain('not started yet');
      expect(html).toContain('1 of 1 great so far');
      expect(html).toContain('Today is not over yet');
    });

    it('does not compare night with day until the day is over', () => {
      const html = forDay(
        [...same(12, EARLY), ...Array.from({ length: 12 }, () => visit('NOT_WEIGHED', DAY))],
        lastHours,
      );
      expect(html).toContain('Today is not over yet');
      expect(html).not.toContain('did worse');
    });

    it('is over at 06:00 the next morning', () => {
      const html = forDay(same(2, DAY), new Date('2026-12-17T02:00:00.000Z'));
      expect(html).not.toContain('not started yet');
      expect(html).not.toContain('not over yet');
    });

    it('a day that has ended has every part started', () => {
      const html = forDay(same(2, '2026-12-15T06:00:00.000Z'), morning, '2026-12-15');
      expect(html).not.toContain('not started yet');
      expect(html).not.toContain('not over yet');
    });
  });

  it('says no trucks for a part of the day that had none', () => {
    expect(picture(same(2, NIGHT))).toContain('no trucks');
  });

  it('says the night was worse only when both parts have enough trucks and differ a lot', () => {
    const night = [
      ...same(6, NIGHT),
      ...Array.from({ length: 6 }, () => visit('NOT_WEIGHED', NIGHT)),
    ];
    const html = picture([...night, ...same(12, DAY)]);
    expect(html).toContain('worse at night');
    expect(html).not.toContain('too few trucks');
  });

  it('names the most common problem and a sensor fault', () => {
    const html = picture(same(4), [
      orphan('MISSED'),
      orphan('MISSED'),
      orphan('NOT_ADMITTED', 'position_sensor_fault (exit_end_high)'),
    ]);
    expect(html).toContain('most common problem was Missed (2 trucks)');
    expect(html).toContain('position sensor fault');
  });

  it('is cheerful when nothing went wrong, and clear on an empty day', () => {
    expect(picture(same(3))).toContain('No problems');
    expect(picture([])).toContain('No trucks were weighed');
  });

  it('is plain HTML an email program shows: no script, no link, no web font', () => {
    const html = picture([...same(2), visit('DIFFERENT')], [orphan('MISSED')]);
    expect(html).not.toMatch(/<script|<link|<img|@import|src=|href=/i);
  });
});

describe('the picture as a page', () => {
  const page = (next: string | null = null) =>
    renderPicturePage(
      dayReport({
        visits: [visit('SAME')],
        orphans: [],
        day: '2026-12-16',
        timeZone: 'Asia/Muscat',
        weighbridgeId: 'WB02',
      }),
      { prev: '2026-12-15', next },
    );

  it('is a whole page with the picture, a title and links to the other days and the table', () => {
    const html = page('2026-12-17');
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<title>WB02 2026-12-16</title>');
    expect(html).toContain('1 of 1 truck went great');
    expect(html).toContain('href="/picture?day=2026-12-15"');
    expect(html).toContain('href="/picture?day=2026-12-17"');
    expect(html).toContain('href="/?day=2026-12-16"');
    expect(html).toContain('href="/report.csv?day=2026-12-16"');
  });

  it('has no link to a later day when there is none', () => {
    expect(page()).not.toContain('Next day');
  });
});
