import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withDefaults } from '@tellcut/engine';
import { blockDir, libraryRoot, listLibrary, loadProjectFx, removeBlock, savePreset, useBlock } from '@tellcut/media-node';
import { makeProject, tempProjects } from '@tellcut/media-node/library/fixture';
import { importFx } from '@tellcut/plugins/browser-fx';
import { libraryCommand } from './library.ts';

function fixture() {
  const projects = tempProjects(), root = libraryRoot(projects);
  const dir = makeProject(projects, 'from'), projectDir = makeProject(projects, 'to');
  const write = (w: number) => writeFileSync(join(dir, 'project.json'), JSON.stringify({
    version: 1, meta: { name: 'First', width: 1080, height: 1920, fps: 30, duration: 3, plugins: [], cut: { crf: 18, preset: 'medium' },
      mix: { master: 0.9, compressor: { threshold: -14, ratio: 3, attack: 0.01, release: 0.2 }, reverb: { seconds: 1.6, send: 0.35 } } },
    sources: {}, media: {}, grids: [], tracks: [{ id: 'overlay', kind: 'overlay', items: [
      { id: 'n1', type: 'common.notify', start: 0, end: 1, params: { items: 'private media/example.jpg', x: 0.47, w } },
      { id: 'n2', type: 'common.notify', start: 1, end: 3, params: { items: 'private', x: 0.6 } },
    ] }],
  }));
  write(0.81);
  const run = (...args: string[]) => libraryCommand(['preset', 'from', ...args], { projects, thumb: false });
  return { projects, root, projectDir, run, write };
}

test('saving a selected item stores only its style, loads in Node and browser, and keeps an independent project copy', async () => {
  const { projects, root, projectDir, run, write } = fixture();
  try {
    const args = ['n1', 'fx.mintNotice', '--name', 'Mint'];
    await run(...args);
    const [entry] = listLibrary(root).blocks;
    expect(entry.types[0]).toMatchObject({ name: 'Mint', type: 'fx.mintNotice', presetOf: 'common.notify' });
    const source = readFileSync(join(blockDir(root, entry.slug), entry.main), 'utf8');
    expect(source.length).toBeLessThan(1000);
    expect(source).not.toMatch(/private|example|import|function/);
    const { file } = await useBlock({ root, projectDir, projectId: 'to', slug: entry.slug });
    write(0.78);
    await expect(run(...args)).rejects.toThrow(/--replace/);
    await run(...args, '--replace');
    expect(listLibrary(root).blocks[0].version).not.toBe(entry.version);
    removeBlock(root, entry.slug);
    for (const fx of [await loadProjectFx(projectDir, [file]), await importFx(pathToFileURL(join(projectDir, 'project.json')).href, [file])]) {
      expect(fx.errors).toEqual([]);
      const type = fx.plugin.items![0];
      expect(type.presetDefaults).toEqual({ x: 0.47, w: 0.81 });
      expect(withDefaults(type.params, { w: 0.75 })).toMatchObject({ x: 0.47, w: 0.75 });
    }
  } finally { rmSync(projects, { recursive: true, force: true }); }
});

test('an attached sound cannot displace an existing project type', async () => {
  const { projects, root, projectDir } = fixture();
  try {
    const saved = await savePreset({ root, projectId: 'from', preset: {
      preset: 1, type: 'fx.notice', base: 'common.notify', label: 'Notice', doc: '', defaults: { x: 0.5 },
      sounds: { 'fx.chalk-title': { base: 'common.recv' } },
    } });
    if ('conflict' in saved) throw new Error('unexpected conflict on save');
    await expect(useBlock({ root, projectDir, projectId: 'to', slug: saved.entry.slug, fx: ['fx/chalk.js'] }))
      .rejects.toMatchObject({ code: 'library.idTaken', params: { type: 'fx.chalk-title' } });
  } finally { rmSync(projects, { recursive: true, force: true }); }
});

test('saving words requires explicit keys and uses the requested item', async () => {
  const { projects, root, run } = fixture();
  try {
    await expect(run('absent', 'fx.missing')).rejects.toThrow();
    await expect(run('n2', 'fx.missing', '--params', 'w')).rejects.toThrow();
    await expect(run('n2', '../bad')).rejects.toThrow();
    expect(listLibrary(root).blocks).toHaveLength(0);
    await run('n1', 'fx.words', '--params', 'items');
    await run('n2', 'fx.other');
    const blocks = listLibrary(root).blocks;
    const js = (type: string) => {
      const e = blocks.find(b => b.types[0].type === type)!;
      return readFileSync(join(blockDir(root, e.slug), e.main), 'utf8');
    };
    expect(js('fx.words')).toContain('private');
    expect(js('fx.words')).not.toContain('"x"');
    expect(js('fx.other')).toContain('"x": 0.6');
    expect(js('fx.other')).not.toContain('private');
  } finally { rmSync(projects, { recursive: true, force: true }); }
});
