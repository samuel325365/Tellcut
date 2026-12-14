import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttp } from '../http.ts';
import type { SourceCtx } from '../types.ts';
import { describe as describeSpecies, matchSpecies, pokeapi } from './index.ts';

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
/** PokeAPI's GraphQL since November 2026 (the old beta.pokeapi.co/graphql/v1beta answers 404) */
const GQL = 'https://graphql.pokeapi.co/v1beta2';
let dir: string, sent: Array<{ url: string; body?: string }>, gqlAnswer: string | null;
const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url), body = typeof init?.body === 'string' ? init.body : undefined;
  sent.push({ url: u, body });
  const json = (b: string) => new Response(b, { headers: { 'content-type': 'application/json' } });
  if (u === GQL) {
    if (gqlAnswer) return json(gqlAnswer);
    // the new schema has no pokemon_v2_ prefix and refuses pokemonspecies_by_pk: one species is a list of at most one
    if (body!.includes('s: pokemonspecies(where: {id: {_eq: $id}}, limit: 1)')) return json(fx('gql-25'));
    if (body!.includes('s: pokemonspecies(where: {id: {_eq: 25}}, limit: 1)')) return json('{"data":{"s":[{"name":"pikachu"}]}}');
    if (body!.includes('species: pokemonspecies(order_by: {id: asc})')) return json(fx('gql-index'));
    return json('{"errors":[{"extensions":{"path":"$.selectionSet","code":"validation-failed"},"message":"query not recognised by the fake"}]}');
  }
  if (u.includes('graphql')) return new Response('Not Found', { status: 404 });
  if (u.endsWith('/99999.png') || u.includes('/home/shiny/134')) return new Response('Not Found', { status: 404 });
  return new Response('PNG-bytes', { headers: { 'content-type': 'image/png' } });
}) as typeof fetch;
const ctx = (): SourceCtx => {
  const http = createHttp({ source: 'pokeapi', cacheDir: dir, limits: pokeapi.limits, fetch: fakeFetch });
  return { http, sub: () => http, options: {}, tmpDir: dir };
};
const gqlCalls = () => sent.filter((s) => s.url.includes('graphql')).length;
afterEach(() => expect(sent.filter((s) => s.url.includes('graphql')).map((s) => s.url).filter((u) => u !== GQL)).toEqual([]));

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'poke-')); sent = []; gqlAnswer = null; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('a name in Chinese, English or Japanese, part of one, or a number finds the species; exact names first', () => {
  const all = JSON.parse(fx('gql-index')).data.species;
  expect(matchSpecies(all, '皮卡丘').map((s: any) => s.id)).toEqual([25]);
  expect(matchSpecies(all, 'pikachu').map((s: any) => s.id)).toEqual([25]);
  expect(matchSpecies(all, 'リザードン').map((s: any) => s.id)).toEqual([6]);
  expect(matchSpecies(all, '#025').map((s: any) => s.id)).toEqual([25]);
  expect(matchSpecies(all, '妙蛙').map((s: any) => s.id)).toEqual([1, 2, 3]);
  expect(matchSpecies(all, '雷丘')[0].id).toBe(26);
  expect(matchSpecies(all, 'zzzz')).toEqual([]);
});

test('search answers from the name list, kept for 30 days, with the artwork as its preview', async () => {
  const hits = await pokeapi.search({ text: '噴火龍', opts: {}, limit: 5 }, ctx());
  expect(hits).toEqual([{ ref: 'pokeapi:6', source: 'pokeapi', id: '6', kind: 'image', title: '噴火龍（Charizard）#006',
    thumbUrl: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/official-artwork/6.png', detail: '官方插圖 · 去背 PNG' }]);
  await pokeapi.search({ text: '伊布', opts: { style: 'home', shiny: 'true' }, limit: 5 }, ctx());
  expect(gqlCalls()).toBe(1);
  const home = await pokeapi.search({ text: 'eevee', opts: { style: 'home', shiny: 'true' }, limit: 5 }, ctx());
  expect(home[0]).toMatchObject({ ref: 'pokeapi:133-home-shiny', thumbUrl: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/shiny/133.png' });
  await expect(pokeapi.search({ text: 'x', opts: { style: '3d' }, limit: 5 }, ctx())).rejects.toThrow('--opt style 只能是 artwork 或 home');
});

test('get downloads the picture its id names, credited to its owners', async () => {
  const f = await pokeapi.get('25-home', ctx());
  expect(sent.at(-1)!.url).toBe('https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/home/25.png');
  expect(f).toMatchObject({ kind: 'image', file: join(dir, 'pokeapi-25-home.png'), meta: { source: 'pokeapi', id: '25-home', title: '皮卡丘（Pikachu）#025 HOME', license: expect.stringContaining('Nintendo') } });
  await expect(pokeapi.get('pikachu', ctx())).rejects.toMatchObject({ kind: 'missing' });
  await expect(pokeapi.get('99999', ctx())).rejects.toMatchObject({ kind: 'missing', message: '沒有編號 99999 的寶可夢' });
  await expect(pokeapi.get('134-home-shiny', ctx())).rejects.toMatchObject({ kind: 'missing', message: '水伊布（Vaporeon）#134 沒有 HOME 圖（異色）' });
});

test('data tells a species in Traditional Chinese: types, stats with their total, abilities, family, Pokédex text', async () => {
  const out = await pokeapi.data!('皮卡丘', ctx());
  expect(out.split('\n').slice(0, 9)).toEqual([
    '皮卡丘（Pikachu／ピカチュウ）#025　鼠寶可夢',
    '屬性：電',
    '身高 0.4 m、體重 6.0 kg',
    '種族值：HP 35、攻擊 55、防禦 40、特攻 50、特防 50、速度 90（合計 320）',
    '特性：靜電、避雷針（隱藏特性）',
    '進化家族：皮丘、皮卡丘、雷丘',
    '第 1 世代；捕獲率 190',
    '圖鑑：臉頰兩側有著小小的電力袋。遇到危險時就會放電。',
    '',
  ]);
  expect(out).toContain('pokeapi:25-home');
  expect(await pokeapi.data!('不存在的', ctx())).toBe('找不到寶可夢「不存在的」（中文、英文、日文名或編號都可以）');
  expect(sent.find((s) => s.body?.includes('$id'))!.body).toContain('"variables":{"id":25}');
});

test('a species the GraphQL answers with an empty list is reported, never described', async () => {
  await pokeapi.search({ text: '25', opts: {}, limit: 5 }, ctx()); // the name list, cached
  gqlAnswer = '{"data":{"s":[]}}';
  await expect(pokeapi.data!('皮卡丘', ctx())).rejects.toMatchObject({ kind: 'broken', message: '查不到 25 號的資料' });
  await expect(pokeapi.check(ctx())).rejects.toMatchObject({ kind: 'broken', message: expect.stringContaining('查不到 25 號') });
});

test('a GraphQL answer with errors is never cached; a refused query hides the source only from the health check', async () => {
  gqlAnswer = '{"errors":[{"extensions":{"path":"$.selectionSet.species","code":"validation-failed"},"message":"field \'pokemonspecies\' not found"}]}';
  // a search's refused query is about that request (http.ts reads other 4xx so): it must not hide the source until `npm run sources`
  await expect(pokeapi.search({ text: 'x', opts: {}, limit: 5 }, ctx())).rejects.toMatchObject({ kind: 'temporary', message: expect.stringContaining('not found') });
  await expect(pokeapi.check(ctx())).rejects.toMatchObject({ kind: 'broken', message: expect.stringContaining('not found') });
  // Hasura's database trouble comes with HTTP 200 too: passing, even in the check
  gqlAnswer = '{"errors":[{"extensions":{"path":"$","code":"unexpected"},"message":"database query error"}]}';
  await expect(pokeapi.search({ text: 'x', opts: {}, limit: 5 }, ctx())).rejects.toMatchObject({ kind: 'temporary' });
  await expect(pokeapi.check(ctx())).rejects.toMatchObject({ kind: 'temporary' });
  gqlAnswer = null;
  expect(await pokeapi.search({ text: '25', opts: {}, limit: 5 }, ctx())).toHaveLength(1);
  expect(await pokeapi.check(ctx())).toEqual({ zh: 'GraphQL 可連線（25 號是 pikachu）', en: 'GraphQL answers (number 25 is pikachu)' });
  expect(describeSpecies).toBeTypeOf('function');
});
