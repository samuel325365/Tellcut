// How far down the frame an item at the top reaches, from its params alone (no page): for the cut script's avoidBurned fallback,
// which moves our captions off the footage's own caption row to the top of the frame and, when something already sits up there,
// puts them under it if it is a thin bar or a one-line header rather than leaving them on the row. Only the blocks and looks whose
// place is a formula are answered; anything else is null (the caller then treats the whole top as taken). The answers are a little
// generous, never short: measured against the built player on 9:16 and 16:9 (2026-12-02), a bar's, segments' and dots' edge to
// within half a pixel, paws 1–4 px over (every frame of the item, the landing prints included), a one-line chip 3–10 px, a
// one-line kicker 5–19 px; a wrapped title can come out a line over (the wrap is estimated with textEm's widths, which run wide
// for lowercase Latin).
import { textEm } from '@tellcut/engine';
import { dotRow } from './progress.ts';
import { pawSize } from './progress/paws.ts';
import { headerTop, kickerPx } from './header.ts';

/** a wrapped chip title's line in em: the label's line box is the font's normal line height (Noto Sans TC's is about 1.45) */
const LINE = 1.5;
/** a one-line chip row in em: the chip is a normal line plus its 0.1 em padding above and below (measured 1.64–1.67) */
const CHIP = 1.75;
/** kicker: the title's line-height and the small line's (header.ts drawKicker), and what a glyph may hang below the title's last
 *  line box: 1.15 is tighter than the font's own 1.45, so a descender (g, p, y) can reach about 0.15 em past it */
const TITLE = 1.15, SMALL = 1.3, HANG = 0.15;
/** paws, in print lengths below the lane's top: a row is PAW_ROW prints high, but the newest print lands from 1.4 times its size
 *  (drawn prints measured up to 1.55, 1.58 in theory) and an emoji or picture stamp's box turns with its tilt (measured up to 1.66) */
const PAW_REACH = 1.6, STAMP_REACH = 1.7;

/** how many lines `text` takes wrapped in `room` px at `px`, each character `spacing` px wider (letter-spacing), as the browser
 *  wraps it: between any two CJK characters, Latin words whole (one too long for a line sticks out on a line of its own), each
 *  piece textEm wide; the spacing is folded into the box (a character is at least 0.55 em wide, so this never runs short of it) */
function wrapped(text: string, px: number, room: number, spacing = 0): number {
  const em = Math.max(1, room / (px + spacing / 0.55));
  let lines = 0;
  for (const para of String(text ?? '').split('\n')) {
    let w = 0;
    lines++;
    for (const tok of para.match(/[A-Za-z0-9'’.,!?:;-]+\s*|\s+|./gu) ?? []) {
      if (w > 0 && w + textEm(tok.trimEnd()) > em && !/^\s+$/.test(tok)) { lines++; w = 0; }
      w += textEm(w ? tok : tok.trimStart());
    }
  }
  return Math.max(1, lines);
}

/**
 * The lower edge (a fraction of the frame height) of what `type` drawn with params `p` (its defaults filled in) takes when it sits
 * at the top of a W × H frame with the theme's `safe` margins; null when it is not one of the blocks answered here, or not at the
 * top in a way this can tell.
 */
export function topRoom(type: string, p: Record<string, unknown>, W: number, H: number, safe: { top: number; side: number }): number | null {
  const k = Math.min(W, H) / 1080, num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  if (type === 'common.progress') {
    // on the top safe margin: y left at -1 and position top
    if (num(p.y, -1) >= 0 || p.position === 'bottom') return null;
    const th = num(p.thickness, 12) * k;
    if (p.mode === 'bar' || p.mode === 'segments') return safe.top + th / H;
    // a dot as progress.ts sizes it (dotRow), the current one 1.35 times that, centred on the bar's middle; icons are larger
    if (p.mode === 'dots' && !String(p.icons ?? '').trim()) {
      const n = Math.max(1, Math.floor(num(p.dots, 5))), { base } = dotRow(n, W * (1 - 2 * safe.side), th, 1.8 * num(p.iconSize, 1));
      return safe.top + (th / 2 + (base * 1.35) / 2) / H;
    }
    if (p.mode === 'paws') return safe.top + ((String(p.runner ?? '').trim() ? STAMP_REACH : PAW_REACH) * pawSize(num(p.thickness, 12), num(p.iconSize, 1), W, H)) / H;
    return null;
  }
  if (type === 'common.header') {
    if (p.look !== 'chip' && p.look !== 'kicker') return null;
    const px = (num(p.size, 3) / 100) * H, top = headerTop(num(p.y, -1), safe.top, W, H) * H, room = W * (1 - 2 * safe.side);
    if (p.look === 'chip') {
      // the chip and the title on one row; a title too long for the room beside the chip wraps (header.ts: the label's maxWidth)
      const chipW = (textEm(String(p.no ?? '')) * 1.1 + 0.9 + 0.5) * px, lines = wrapped(String(p.text ?? ''), px, Math.max(px, room - chipW));
      return (top + Math.max(CHIP, lines * LINE) * px) / H;
    }
    // kicker: the small line (kickerSize, or 0.44 of the title, shrunk to fit; dot 14 + gap 12, 3 px letter spacing), a 6 px gap,
    // then the title (1 px letter spacing) wrapped in the room
    const kick = String(p.kicker ?? ''), kpx = kickerPx(kick, num(p.kickerSize, 0), px, H, k, room);
    const small = kick ? wrapped(kick, kpx * 1.1, room - 26 * k, 3 * k) * SMALL * kpx + 6 * k : 0;
    const lines = wrapped(String(p.text ?? '').replace(/[【】]/g, ''), px, room, k);
    return (top + small + (lines * TITLE + HANG) * px) / H;
  }
  return null;
}
