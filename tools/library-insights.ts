// A short, ranked answer for the editing agent. Loading all the parameter docs is a separate, explicit catalog request.
import { OLD_BLOCKS, type Plugin } from '@tellcut/engine';
import { blockKey, libraryHistory, libraryRoot, listLibrary, loadEntry, styleGroups, tagEntry,
  type BlockEntry, type LibraryFilm, type LibraryTags, type StyleEntry } from '@tellcut/media-node';
import { plugins } from '@tellcut/plugins';
import { handleOf } from '@tellcut/protocol';
import { parseArgs } from './args.ts';
import { Usage } from './usage.ts';

type Kind = 'block' | 'sfx' | 'music';
interface Card {
  kind: Kind;
  id: string;
  group: string;
  name: string;
  desc: string;
  category?: string;
  entry?: BlockEntry | StyleEntry;
  base?: string;
}

const unique = (xs: (string | undefined)[]) => [...new Set(xs.filter((s): s is string => !!s))];
const short = (s: string, n: number) => {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > n ? clean.slice(0, n) + '…' : clean;
};
const tagText = (tags: LibraryTags) => [
  tags.genres?.length && '題材 ' + tags.genres.join(','),
  tags.looks?.length && '風格 ' + tags.looks.join(','),
].filter(Boolean).join(' ');

function usage(cards: Card[], history: LibraryFilm[]) {
  const counts = new Map<LibraryFilm, number>();
  for (const film of history) {
    let n = 0;
    for (const { id, kind, entry } of cards) {
      const key = kind === 'music' ? 'music:' + id : id;
      if (!Object.hasOwn(film.counts, key)) continue;
      // A name like fx.title in an unrelated project is not evidence this entry was used.
      if (entry && kind !== 'music' && !film.copies.includes(entry.slug) &&
          !(film.id === entry.from.project && film.modules.includes(entry.from.file))) continue;
      n += film.counts[key];
    }
    if (n) counts.set(film, n);
  }
  const films = [...counts.keys()];
  const genres = unique([...cards.flatMap(c => c.entry?.tags?.genres ?? []), ...films.map(f => f.genre)]);
  const looks = unique([...cards.flatMap(c => c.entry?.tags?.looks ?? []), ...films.flatMap(f => f.looks)]);
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const count = total ? `${total}次/${films.length}片` : '未使用';
  const note = [total ? `${count} 最近 ${films.slice(0, 2).map(f => f.id).join(',')}` : count,
    tagText({ genres: genres.slice(0, 3), looks: looks.slice(0, 3) })].filter(Boolean).join(' ');
  return { films, total, genres, looks, count, note };
}

async function musicCards(root: string, styles: StyleEntry[]): Promise<Card[]> {
  const cards: Card[] = [];
  for (const [group, members] of await styleGroups(root, styles)) {
    for (const { style, entry } of members) {
      cards.push({ kind: 'music', group, id: style.id, name: entry?.name ?? style.label,
        desc: entry?.desc ?? style.doc, entry, category: style.defaults.bpm + 'bpm' });
    }
  }
  return cards;
}

/** Keep list useful when a module is temporarily broken. Pick only suggests usable modules. */
export async function libraryList(projects: string): Promise<string> {
  const root = libraryRoot(projects), { blocks, styles } = listLibrary(root);
  const history = blocks.length || styles.length ? libraryHistory(projects) : [];
  const music = styles.length ? await musicCards(root, styles) : [];
  function line(card: Card, also?: string) {
    return [card.entry!.slug, card.id, card.name + (card.desc ? ' — ' + short(card.desc, 46) : ''),
      usage([card], history).note, also].filter(Boolean).join('  ');
  }
  const visual = blocks.flatMap(entry => entry.types.map(t => line({
    kind: 'block', group: t.type, id: t.type, name: t.name, desc: t.desc, entry,
  }, t.presetOf && '基於 ' + t.presetOf)));
  const scores = styles.map(entry => {
    const card = music.find(c => c.entry === entry);
    const same = card && music.filter(c => c !== card && c.group === card.group).map(c => c.id);
    return line(card ?? { kind: 'music', group: entry.id, ...entry, entry },
      !card ? '載入失敗' : same?.length ? '編曲相近 ' + same.join(',') : '');
  });
  return ['我的積木（用法：library use <專案> <slug>）：', ...(visual.length ? visual : ['  （還沒有）']),
    '', '我的配樂風格（用法：library use <專案> --style <slug>）：', ...(scores.length ? scores : ['  （還沒有）'])].join('\n');
}

function visualCards(plugin: Plugin, entry?: BlockEntry): Card[] {
  const cards: Card[] = [];
  for (const t of plugin.items ?? []) {
    if (t.onRequest || OLD_BLOCKS[t.type]) continue;
    const meta = entry?.types.find(m => m.type === t.type);
    cards.push({ kind: 'block', id: t.type, entry, group: blockKey(t, t.presetOf ? plugin.sfx : []),
      name: meta?.name ?? t.label, desc: meta?.desc ?? t.doc ?? '', category: meta?.category ?? t.category, base: t.presetOf });
  }
  for (const t of plugin.sfx ?? []) {
    cards.push({ kind: 'sfx', id: t.type, entry, group: t.presetOf ?? t.type, name: t.label,
      desc: t.doc ?? '', category: t.category });
  }
  return cards;
}

const PICK = '用法：library pick [關鍵字] [--kind block|sfx|music] [--genre 題材] [--look 風格] [--avoid 最近幾片] [--limit 筆數]';
export async function libraryPick(projects: string, args: string[]): Promise<string> {
  const flags = parseArgs(args, { '--kind': 'value', '--genre': 'value', '--look': 'value', '--limit': 'value', '--avoid': 'value' }, PICK, { maxWords: 1 });
  const kind = flags.get('--kind') ?? 'block', terms = (flags.words[0] ?? '').trim().toLowerCase().split(/\s+/);
  const limit = Number(flags.get('--limit') ?? 5), avoid = Number(flags.get('--avoid') ?? 0);
  const genre = flags.get('--genre')?.toLowerCase(), look = flags.get('--look')?.toLowerCase();
  if (!['block', 'sfx', 'music'].includes(kind) || !Number.isInteger(limit) || limit < 1 || limit > 20 ||
      !Number.isSafeInteger(avoid) || avoid < 0) throw new Usage(PICK);
  const root = libraryRoot(projects), { blocks, styles } = listLibrary(root), history = libraryHistory(projects);
  const cards: Card[] = [];
  if (kind === 'music') cards.push(...await musicCards(root, styles));
  else {
    for (const entry of blocks) {
      const fx = await loadEntry(root, entry);
      if (!fx.errors.length) cards.push(...visualCards(fx.plugin, entry));
    }
    for (const plugin of plugins) cards.push(...visualCards(plugin));
  }
  const groups = new Map<string, Card[]>();
  for (const c of cards.filter(c => c.kind === kind)) {
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group)!.push(c);
  }
  const recent = new Set(history.slice(0, avoid)), taken = new Set<string>();
  const rows = [...groups.values()].map(members => {
    const stats = usage(members, history);
    const used = stats.films.some(f => recent.has(f));
    if (used) for (const c of members) for (const l of c.entry?.tags?.looks ?? []) taken.add(l.toLowerCase());
    return { members, stats, used };
  });
  const results: { rank: number; line: string }[] = [];
  for (const { members, stats, used } of rows) {
    if (used || stats.looks.some(l => taken.has(l.toLowerCase()))) continue;
    const text = [...members.flatMap(c => [c.id, handleOf(kind === 'music' ? 'style:' + c.id : c.id), c.entry?.slug, c.name,
      c.category, c.desc, c.base]), ...stats.genres, ...stats.looks].join(' ').toLowerCase();
    if (!terms.every(q => text.includes(q)) || (look && !text.includes(look))) continue;
    // Prefer the shared implementation for an exact alias. This saves the agent an extra copy and import.
    const c = members.find(m => terms.includes(m.id.toLowerCase())) ?? members.find(m => !m.entry) ?? members[0];
    const same = members.filter(m => m !== c).map(m => m.id);
    const rank = (genre && stats.genres.some(g => g.toLowerCase() === genre) ? 20 : genre && text.includes(genre) ? 10 : 0)
      + (c.entry ? 6 : 0) + (terms[0] && terms.every(q => (c.id + ' ' + c.name).toLowerCase().includes(q)) ? 5 : 0)
      + Math.min(4, stats.films.length);
    // A shortlist is a routing hint. Leave longer descriptions, tags and recent film names in list.
    const line = [c.id, short(c.name, 22), c.entry && 'use ' + (kind === 'music' ? '--style ' : '') + c.entry.slug,
      kind === 'music' && c.category, stats.count,
      same.length && '≈' + same.join(',')].filter(Boolean).join(' ');
    results.push({ rank, line });
  }
  return results.sort((a, b) => b.rank - a.rank || a.line.localeCompare(b.line)).slice(0, limit)
    .map(r => r.line).join('\n') || '沒有符合的積木或配樂';
}

const TAG = '用法：library tag <slug> [--style] [--genres 旅遊,生活] [--looks 手機,聊天]（- 清空該欄）';
export function libraryTag(root: string, args: string[]): string {
  const flags = parseArgs(args, { '--style': 'switch', '--genres': 'value', '--looks': 'value' }, TAG, { maxWords: 1 });
  const slug = flags.words[0], tags: LibraryTags = {};
  for (const key of ['genres', 'looks'] as const) {
    const value = flags.get('--' + key);
    if (value !== undefined) tags[key] = value === '-' ? [] : value.split(/[,，]/);
  }
  if (!slug || !Object.keys(tags).length) throw new Usage(TAG);
  return slug + ' ' + (tagText(tagEntry(root, slug, flags.has('--style'), tags)) || '已清空標籤');
}
