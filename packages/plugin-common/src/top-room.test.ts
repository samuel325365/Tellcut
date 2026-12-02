// topRoom: how far down an item at the top reaches, for the cut script's avoidBurned fallback (captions pushed under it)
import { progress, dotRow } from './progress.ts';
import { header } from './header.ts';
import { topRoom } from './top-room.ts';

const safe = { top: 0.06, side: 0.05 };
const drawn = (defs: Array<{ key: string; default: unknown }>, own: Record<string, unknown> = {}) => ({ ...Object.fromEntries(defs.map((d) => [d.key, d.default])), ...own });
const bar = (own: Record<string, unknown> = {}) => topRoom('common.progress', drawn(progress.params, own), 1080, 1920, safe);
const head = (own: Record<string, unknown> = {}) => topRoom('common.header', drawn(header.params, own), 1080, 1920, safe);

test('progress on the top margin: a bar, segments and plain dots by their thickness, paws by the lane; the rest unknown', () => {
  expect(bar()).toBeCloseTo(0.06 + 12 / 1920, 6);                       // the default: a 12 px bar
  expect(bar({ thickness: 30 })).toBeCloseTo(0.06 + 30 / 1920, 6);
  expect(bar({ mode: 'segments' })).toBeCloseTo(0.06 + 12 / 1920, 6);
  // the current dot, 1.35 times a dot of 1.8 thicknesses, on the bar's middle: 6 + 14.58 px
  expect(bar({ mode: 'dots' })).toBeCloseTo(0.06 + (6 + (12 * 1.8 * 1.35) / 2) / 1920, 6);
  expect(bar({ mode: 'dots', dots: 3 })).toBeCloseTo(bar({ mode: 'dots' })!, 6);
  expect(bar({ mode: 'dots', icons: '🍜,🍣' })).toBeNull();
  expect(bar({ mode: 'paws' })).toBeCloseTo(0.06 + (1.6 * 42) / 1920, 6);  // a print 3.5 thicknesses long, the landing one 1.4 times that
  expect(bar({ mode: 'paws', runner: '🐾' })).toBeCloseTo(0.06 + (1.7 * 42) / 1920, 6);   // an emoji stamp's box turns with its tilt
  for (const own of [{ mode: 'rocket' }, { mode: 'ring' }, { position: 'bottom' }, { y: 0.3 }]) expect(bar(own)).toBeNull();
  expect(topRoom('common.slam', {}, 1080, 1920, safe)).toBeNull();
});

test('bigger dots and paws (iconSize) reach further down; thin paws stay well inside the lane', () => {
  // iconSize scales the dots as progress.ts draws them (dotRow), up to what the row's width allows
  const w = 1080 * (1 - 2 * safe.side), big = dotRow(5, w, 12, 1.8 * 2).base;
  expect(bar({ mode: 'dots', iconSize: 2 })).toBeCloseTo(0.06 + (6 + (big * 1.35) / 2) / 1920, 6);
  expect(bar({ mode: 'dots', iconSize: 2 })!).toBeGreaterThan(bar({ mode: 'dots' })!);
  expect(bar({ mode: 'paws', iconSize: 1.5 })!).toBeGreaterThan(bar({ mode: 'paws' })!);
  // a thin print is 3.5 thicknesses long, not the lane's whole height
  expect(bar({ mode: 'paws', thickness: 6 })).toBeCloseTo(0.06 + (1.6 * 21) / 1920, 6);
});

test('header chip and kicker: under the progress lane, a line (or two) of their type; a title too long wraps and reaches further', () => {
  const lane = 0.06 + 0.035, chip = head()!;
  expect(chip).toBeCloseTo(lane + (1.75 * 57.6) / 1920, 6);             // the chip: a line of 3 % type and its padding
  expect(chip).toBeLessThan(lane + 0.03 * 2);
  const long = '這是一個非常非常長而且一行絕對放不下的章節標題這是一個非常非常長而且一行絕對放不下的章節標題';
  expect(head({ text: long })!).toBeGreaterThan(chip + 0.03);
  // 9:16's own margins: 46 characters, 11 a line in the 670 px beside the chip, take five lines (the player drew five), not the
  // four their total width would say
  const own = topRoom('common.header', drawn(header.params, { text: long }), 1080, 1920, { top: 0.115, side: 0.12 })!;
  expect(own).toBeGreaterThanOrEqual(0.115 + 0.035 + (5 * 1.5 * 57.6) / 1920 - 1e-9);
  const kicker = head({ look: 'kicker' })!;
  expect(kicker).toBeGreaterThan(chip);
  // the small line and the title at their own line heights: well under two of the old 1.5-em lines
  expect(kicker).toBeLessThan(lane + (1.5 * 0.44 * 57.6 + 1.5 * 57.6) / 1920);
  expect(head({ look: 'kicker', kicker: '' })!).toBeLessThan(kicker);
  expect(head({ look: 'kicker', kickerSize: 2.5 })!).toBeGreaterThan(kicker);
  expect(head({ look: 'kicker', text: 'A question long enough to need a second line under the first one, and then some more words' })!).toBeGreaterThan(kicker + (57.6 * 1.15) / 1920 - 1e-9);
  expect(head({ look: 'big' })).toBeNull();
  expect(head({ y: 0.2 })).toBeGreaterThan(0.2);
});
