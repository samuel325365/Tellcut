// The Tellcut server: project API, jobs, media and export endpoints, and the built player. Loopback only.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve, sep } from 'node:path';
import { createRegistry, type Registry } from '@tellcut/engine';
import { LOOPBACK_HOST, makeThumb, projectRegistry, sendFile } from '@tellcut/media-node';
import { plugins } from '@tellcut/plugins';
import { HttpError, router, sendJson } from './http.ts';
import { ProjectStore, projectRoutes } from './projects.ts';
import { JobQueue, jobRoutes, type JobInfo } from './jobs.ts';
import { mediaRoutes } from './media.ts';
import { exportRoutes } from './export.ts';
import { autoRoutes, type AutoRunner } from './auto.ts';
import { galleryRoutes } from './gallery.ts';
import { libraryRoutes } from './library.ts';
import { liveRoutes } from './live.ts';
import { deleteRoutes, ProjectHolds } from './delete.ts';
import { requestRoutes } from './requests.ts';
import { ChatRunner } from './chat/runner.ts';
import { chatRoutes } from './chat/routes.ts';
import { fsRoutes } from './fs.ts';
import { importRoutes } from './import.ts';
import { uploadRoutes } from './upload.ts';
import { presetRoutes, type PresetPoster } from './presets.ts';
import type { PresetDirs } from '@tellcut/media-node';
import { sourceRoutes } from './sources.ts';
import { TELLCUT_ROOT, claudeCmd, codexCmd, type Sources } from '@tellcut/media-node';
import { join } from 'node:path';

/** extras: contact sheets and transcripts after each analysis (test servers turn them off: each one loads Whisper) */
/** liveTimeout: how long an accept/reject from the chat waits for the editor (ms; tests shorten it) */
export interface AppOptions { projectsDir: string; playerDist?: string; editorDist?: string; registry?: Registry; extras?: boolean; liveTimeout?: number;
  /** the claude command for the chat (tests point it at a fake); default TELLCUT_CLAUDE or claude */
  claude?: string;
  /** Explicitly injecting only a Claude test command keeps that test server off the real Codex account. */
  codex?: string;
  /** Tests run auto jobs on fixture projects without launching models or renderers. */
  autoRunner?: AutoRunner;
  /** where the presets are read from (tests point them at a temporary folder); default guides/presets and <projectsDir>/_presets */
  presetDirs?: PresetDirs;
  /** the outside sources the API menu lists (tests pass their own); default tellcut/sources.json and sources.local.json */
  sources?: () => Sources;
  /** draws a saved library entry's thumbnail (tests pass a stand-in: no Chrome); default the player in headless Chrome */
  libraryThumb?: (root: string, slug: string) => Promise<unknown>;
  /** draws a saved preset's poster from its project (tests pass a stand-in); default the timeline frame or the project's home-page frame */
  presetPoster?: PresetPoster;
  /** how long a request's headers may take and how often that is checked (ms; tests shorten them); default 60 s and Node's 30 s */
  slowHeaders?: { timeout: number; every: number } }

// a page may change things only from this server's own address: the editor's Vite dev server proxies /api here keeping its
// Host (127.0.0.1:5173), so its pages still match; a page on any other local port (another dev server, a notebook) does not
const ownOrigin = (origin: string, host: string | undefined) => origin.toLowerCase() === `http://${(host ?? '').toLowerCase()}`;
// the editor and the player: script files only from here (no inline script), never inside another site's frame
const PAGE_CSP = "script-src 'self'; frame-ancestors 'self'";

export function createApp(o: AppOptions) {
  const store = new ProjectStore(o.projectsDir);
  const registry = o.registry ?? createRegistry(plugins);
  const r = router();
  // first: the gallery player's pictures sit under /api/projects/_gallery/…, which the project and media routes would take
  galleryRoutes(r, { plugins, projectsDir: o.projectsDir });
  const queue = new JobQueue(2);
  // work outside the queue that a delete must wait for (imports, a preset's poster)
  const holds = new ProjectHolds();
  projectRoutes(r, store);
  const auto = autoRoutes(r, store, holds, o.autoRunner);
  jobRoutes(r, queue, () => holds.jobs());
  // a project's analysis finished: its chat may be waiting for it (set once the chat routes exist)
  let analyzed = (_id: string, _since: number, _jobs: JobInfo[]) => {};
  mediaRoutes(r, store, queue, { extras: o.extras !== false, onAnalyzed: (id, since, jobs) => analyzed(id, since, jobs) });
  exportRoutes(r, store, queue, async (dir, p) => { if (o.registry) return { registry: o.registry, fxErrors: [] }; const x = await projectRegistry(dir, plugins, p); return { registry: x.registry, fxErrors: x.fx.errors }; });
  const live = liveRoutes(r, store, { timeout: o.liveTimeout });
  requestRoutes(r, store);
  const tellcutDir = TELLCUT_ROOT;
  const presetDirs = o.presetDirs ?? { repo: join(tellcutDir, 'guides', 'presets'), user: join(o.projectsDir, '_presets') };
  const libraryThumb = o.libraryThumb ?? ((root: string, slug: string) => makeThumb(root, slug, plugins));
  presetRoutes(r, presetDirs, { projectsDir: o.projectsDir, store, plugins, poster: o.presetPoster, thumb: libraryThumb, holds });
  libraryRoutes(r, { projectsDir: o.projectsDir, store, thumb: libraryThumb });
  sourceRoutes(r, o.sources);
  const chat = new ChatRunner({ cmd: o.claude ?? claudeCmd(), codex: o.codex ?? (o.claude === undefined ? codexCmd() : undefined), cwd: tellcutDir, promptFiles: ['apps/server/chat-prompt.md', 'guides/quality.md', 'guides/workflow.md'].map((f) => join(tellcutDir, f)),
    settingsFile: join(tellcutDir, 'apps/server/chat-settings.json'), projectsDir: o.projectsDir });
  analyzed = chatRoutes(r, store, chat, queue, presetDirs).afterAnalysis;
  deleteRoutes(r, store, { queue, chat, holds, live });
  fsRoutes(r);
  importRoutes(r, store, holds);
  uploadRoutes(r, store, holds);
  const all: Array<[string, string | undefined]> = [['/player/', o.playerDist], ['/editor/', o.editorDist]];
  const mounts = all.filter((m): m is [string, string] => !!m[1]).map(([prefix, dir]) => [prefix, resolve(dir)] as const);
  // no limit on a whole request: a dropped file of a few GB takes longer than Node's default 5 minutes (upload.ts), and a cut
  // there loses the whole file. A client too slow to send its headers is still let go: headersTimeout said, as Node's default
  // for it is min(60 s, requestTimeout), 0 here, which would turn it off too.
  const server: Server = createServer({ requestTimeout: 0, headersTimeout: o.slowHeaders?.timeout ?? 60_000, ...(o.slowHeaders ? { connectionsCheckingInterval: o.slowHeaders.every } : {}) }, async (req, res) => {
    try {
      // loopback binding alone does not stop DNS rebinding or cross-site form posts from a page in the user's browser
      if (!LOOPBACK_HOST.test(req.headers.host ?? '')) throw new HttpError(403, 'Forbidden host');
      const origin = req.headers.origin;
      if (origin && req.method !== 'GET' && req.method !== 'HEAD' && !ownOrigin(origin, req.headers.host)) throw new HttpError(403, 'Forbidden origin');
      // a GET from a page on another site or another local port (an <img> pointing here) could start proxies and thumbnails: the
      // browser says where it comes from; the tools send no such header, and a link opening the editor (not /api/) still works
      const site = req.headers['sec-fetch-site'];
      // by the path the router matches: a target in absolute form (http://host/api/…) reaches the same routes
      if ((site === 'cross-site' || site === 'same-site') && new URL(req.url ?? '/', 'http://x').pathname.startsWith('/api/')) throw new HttpError(403, 'Forbidden cross-site request');
      if (await r.handle(req, res)) return;
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (req.method === 'GET' && path === '/') { res.writeHead(302, { Location: '/editor/' }); res.end(); return; }
      for (const [prefix, dir] of mounts) {
        if (req.method !== 'GET' || !path.startsWith(prefix)) continue;
        const f = resolve(dir, path.slice(prefix.length) || 'index.html');
        if (!f.startsWith(dir + sep)) continue;
        res.setHeader('Content-Security-Policy', PAGE_CSP);
        return sendFile(req, res, f);
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message, ...(e.body ?? {}) });
      if (e instanceof URIError) return sendJson(res, 400, { error: 'Malformed URL escape' });
      console.error(e);
      sendJson(res, 500, { error: (e as Error)?.message ?? String(e) });
    }
  });
  return {
    store, registry, queue, holds, server,
    // a port in use rejects (EADDRINUSE) instead of an 'error' no one listens to
    listen: (port = 0) => new Promise<number>((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', () => { server.off('error', no); const p = (server.address() as AddressInfo).port; chat.serverUrl = `http://127.0.0.1:${p}`; ok(p); }); }),
    close: async () => {
      chat.stopAll(); queue.cancelAll();
      const stopping = auto.close();
      server.closeAllConnections();
      await Promise.all([stopping, new Promise<void>((ok) => server.close(() => ok()))]);
    },
  };
}
