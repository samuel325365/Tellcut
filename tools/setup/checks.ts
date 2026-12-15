// What Tellcut needs on a PC, checked one by one (spec 2026-10-17-studio-handover §7–8). npm run setup installs what it can and
// then runs these. Neither command sends chat messages to check sign-in.
// Everything here is in English, like examples.ts: the people who run setup and doctor have just cloned Tellcut from GitHub
// (the other tools print Chinese). Texts that come from media-node are Chinese there: a provider's check and a source's check
// carry their own English beside it (ProviderStatus.en, SourceError.en), the rest (an ExeSpec's install) get theirs here.
import { exec, execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { release as osRelease } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromeSpec, CLAUDE, CLAUDE_MIN_VERSION, claudeCmd, claudeEnv, CODEX, codexCmd, editorBuildStale, facesProvider, FFMPEG, FFPROBE, loadProvidersConfig, locate, modelsDir, ocrProvider, playerBuildStale, PY_PROJECT, runUv, shellQuote, TELLCUT_ROOT, UV, type ExeSpec, type Provider, type ProviderStatus } from '@tellcut/media-node';

const run = promisify(execFile);
/** a whole command line through the shell (claude is a .cmd file; TELLCUT_CLAUDE may be a command with arguments) */
const runLine = (line: string, timeout = 60000) => promisify(exec)(line, { windowsHide: true, timeout, env: claudeEnv() });

/** `warn`: an ok row with something to know and do (marked !); it never fails setup or doctor */
export interface Check { name: string; ok: boolean; detail: string; fix?: string; warn?: string }

/** "ffmpeg version 8.0.1-essentials…" → 8 */
export const ffmpegMajor = (versionText: string) => { const m = /ffmpeg version n?(\d+)\./.exec(versionText); return m ? Number(m[1]) : null; };
/** "2.1.281 (Claude Code)" is at least "2.1.242"; null when the text has no version */
export const versionAtLeast = (versionText: string, min: string): boolean | null => {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(versionText);
  if (!m) return null;
  const a = m.slice(1).map(Number), b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};
export const nodeMajor = (v = process.versions.node) => Number(v.split('.')[0]);

const where = (spec: ExeSpec) => locate(spec);
const fromLabel = { env: 'environment variable', vendor: 'tellcut/vendor', known: 'install folder', path: 'PATH' } as const;

/** Chinese, Japanese or full-width text: a message from media-node or a source that has no English of its own */
export const hasCjk = (s: string) => /[⺀-鿿＀-￯]/.test(s);
/** `s` when it reads in English (a system's own error message mostly does), else undefined */
const english = (s: string | undefined) => (s && !hasCjk(s) ? s : undefined);

export const CODEX_CHECK = 'Codex CLI (codex)';
export const CLAUDE_CHECK = 'Claude Code (claude)';

/** how to install each program, in English (media-node's ExeSpec.install is in Chinese, for the other tools) */
export function installHint(spec: ExeSpec, platform: NodeJS.Platform = process.platform): string {
  const hints: Record<string, string> = {
    TELLCUT_FFMPEG: platform === 'darwin' ? 'install the full build with stabilisation (vid.stab) from Homebrew: brew install ffmpeg-full'
      : 'run npm run setup in tellcut/ (it downloads it into tellcut/vendor/ffmpeg)',
    TELLCUT_UV: 'run npm run setup in tellcut/ (it downloads it into tellcut/vendor/uv)',
    TELLCUT_CHROME: 'install Google Chrome (https://www.google.com/chrome/). Export and check need the real Chrome: the Chromium Playwright downloads cannot play H.264',
    TELLCUT_CODEX: 'install Codex CLI (npm install -g @openai/codex) and run codex login',
    TELLCUT_CLAUDE: 'install Claude Code (https://claude.com/claude-code) and run claude to sign in',
  };
  hints.TELLCUT_FFPROBE = hints.TELLCUT_FFMPEG;
  return hints[spec.env] ?? english(spec.install) ?? `install ${spec.name}, or point ${spec.env} at it`;
}

export function checkPlatform(platform: NodeJS.Platform = process.platform, release = osRelease()): Check {
  if (platform === 'win32') return { name: 'Windows', ok: true, detail: platform };
  if (platform === 'darwin') return { name: 'macOS', ok: true, detail: `Darwin ${release}` };
  return { name: 'System', ok: false, detail: `this is ${platform}`, fix: 'Tellcut supports Windows 10/11 and macOS' };
}

/** `ffmpeg -filters` lists vidstabdetect and vidstabtransform: stabilised cuts need them (Homebrew's plain ffmpeg has neither) */
export const hasVidstab = (filters: string) => /\bvidstabdetect\b/.test(filters) && /\bvidstabtransform\b/.test(filters);

/** The first release of each Node major that no longer ends now and then with a fail-fast (0xC0000409) on Windows when its dynamic
 *  ports run out (a test run starting and closing many servers meets it, and so can a long day of the server). 25 is not a
 *  long-term release and the others are below or past the bug: checkNode's minimum speaks for those. */
export const NODE_FAIL_FAST_FIXED: Readonly<Record<number, string>> = { 24: '24.22.2', 26: '26.13.0' };
/** the release to update to when this Node on this system has that fail-fast, else null */
export function nodeFailFastFix(v = process.versions.node, platform: NodeJS.Platform = process.platform): string | null {
  const fixed = platform === 'win32' ? NODE_FAIL_FAST_FIXED[nodeMajor(v)] : undefined;
  return fixed && versionAtLeast(v, fixed) === false ? fixed : null;
}

export function checkNode(v = process.versions.node, platform: NodeJS.Platform = process.platform): Check {
  if (nodeMajor(v) < 24) return { name: 'Node.js', ok: false, detail: `v${v}`, fix: 'install Node.js 24 or later (https://nodejs.org/)' };
  const fixed = nodeFailFastFix(v, platform);
  return fixed ? { name: 'Node.js', ok: true, detail: `v${v}`, warn: `on Windows this version now and then crashes (0xC0000409) when it runs out of network ports: update Node.js to ${fixed} or later (https://nodejs.org/)` }
    : { name: 'Node.js', ok: true, detail: `v${v}` };
}

export function checkNpm(): Check {
  return existsSync(join(TELLCUT_ROOT, 'node_modules', '.package-lock.json')) ? { name: 'npm packages', ok: true, detail: 'node_modules' }
    : { name: 'npm packages', ok: false, detail: 'not installed yet', fix: 'npm run setup' };
}

async function exeVersion(spec: ExeSpec, args: string[]): Promise<Check> {
  const f = where(spec);
  if (!f) return { name: spec.name, ok: false, detail: 'not found', fix: installHint(spec) };
  try {
    const { stdout } = await run(f.path, args, { windowsHide: true, timeout: 60000 });
    return { name: spec.name, ok: true, detail: `${stdout.trim().split(/\r?\n/)[0].slice(0, 70)} (${fromLabel[f.from]})` };
  } catch (e) { return { name: spec.name, ok: false, detail: `${f.path} does not run: ${(e as Error).message.slice(0, 100)}`, fix: installHint(spec) }; }
}

export async function checkFfmpeg(): Promise<Check[]> {
  const ff = await exeVersion(FFMPEG, ['-hide_banner', '-version']);
  if (ff.ok) {
    const major = ffmpegMajor(ff.detail);
    if (major !== null && major < 8) Object.assign(ff, { ok: false, fix: `Tellcut needs ffmpeg 8 or later (this one is ${major}): ${process.platform === 'darwin' ? installHint(FFMPEG) : 'npm run setup downloads it into tellcut/vendor'}` });
  }
  // macOS only: Windows' vendored build has vid.stab, and a Mac's plain Homebrew ffmpeg does not
  if (ff.ok && process.platform === 'darwin') {
    const filters = await run(locate(FFMPEG)!.path, ['-hide_banner', '-filters'], { timeout: 60000 }).then((r) => r.stdout, () => null);
    if (filters === null) ff.detail += ' (cannot tell whether it has stabilisation, vid.stab: ffmpeg -filters does not run)';
    else if (!hasVidstab(filters)) Object.assign(ff, { ok: false, detail: `${ff.detail}: no stabilisation (vid.stab)`, fix: installHint(FFMPEG) });
  }
  return [ff, await exeVersion(FFPROBE, ['-hide_banner', '-version'])];
}

export const checkUv = () => exeVersion(UV, ['--version']);

export async function checkPython(): Promise<Check> {
  if (!existsSync(join(TELLCUT_ROOT, '.venv'))) return { name: 'Python environment', ok: false, detail: 'tellcut/.venv is not there yet', fix: 'npm run setup' };
  try {
    const out = await runUv(['run', '--project', PY_PROJECT, '--quiet', '--no-sync', 'python', '-c',
      'import sys, faster_whisper, PIL, pillow_heif, opencc, av, numpy, yt_dlp, mediapipe; print(sys.version.split()[0], sys.prefix)']);
    return { name: 'Python environment', ok: true, detail: `Python ${out.trim().split(' ')[0]} (tellcut/.venv)` };
  } catch (e) { return { name: 'Python environment', ok: false, detail: (e as Error).message.slice(0, 120), fix: 'npm run setup' }; }
}

/** the file written last into a model folder: without it the folder is an interrupted copy or download */
export const MODEL_COMPLETE = '.tellcut-complete';
export { modelsDir } from '@tellcut/media-node';
/** the speech model transcription will use: TELLCUT_WHISPER_MODEL first, as transcribe.py does */
export const whisperModelName = (configured: string) => process.env.TELLCUT_WHISPER_MODEL ?? configured;
/** the small model the tests transcribe with (about 75 MB; tools/test-env.ts): each of them loading large-v3-turbo ran a machine
 *  short of memory in a full npm test (faster-whisper's mkl_malloc failed and the job with it). npm run setup puts it next to the
 *  user's model; a test run without it downloads it on first use (transcribe.py). */
export const TEST_WHISPER_MODEL = 'tiny';

/** tellcut's own copy of the faster-whisper model `model` (plain files, see tools/py/transcribe.py), if it is complete */
export function whisperModelDir(model: string, dir = modelsDir()): string | null {
  const d = join(dir, 'whisper', model);
  return existsSync(join(d, 'model.bin')) && existsSync(join(d, MODEL_COMPLETE)) ? d : null;
}

/** the same model in a Hugging Face cache (this user's own, before Tellcut had its copy): its complete snapshot folder */
export function hfCachedWhisper(model: string, hfHome: string): string | null {
  const hub = join(hfHome, 'hub');
  if (!existsSync(hub)) return null;
  for (const d of readdirSync(hub)) {
    if (!d.startsWith('models--') || !d.endsWith(`--faster-whisper-${model}`)) continue;
    const snaps = join(hub, d, 'snapshots');
    if (!existsSync(snaps)) continue;
    for (const s of readdirSync(snaps)) if (existsSync(join(snaps, s, 'model.bin'))) return join(snaps, s);
  }
  return null;
}

export function checkWhisperModel(model: string): Check {
  const dir = whisperModelDir(model);
  return dir ? { name: 'Speech model', ok: true, detail: `${model} (tellcut/models/whisper)` }
    : { name: 'Speech model', ok: false, detail: `${model} is not downloaded yet`, fix: 'npm run setup (about 1.6 GB; copied instead when this PC\'s Hugging Face cache has it already)' };
}

/** fonts.css with its faces: one with none (an offline download used to write that, review R4-T2) leaves every font to the system.
 *  `named`: font files kept under their own name in files/ with no @font-face (INTER_3D, the TTF ThreeKit's loadFont and word3d extrude 3D letters from).
 *  An install from before they were added has a full fonts.css but not them, and the 3D letters quietly become cut-outs. */
export function checkFonts(dir = join(TELLCUT_ROOT, 'apps', 'player', 'public', 'fonts'), named: string[] = [], families: string[] = []): Check {
  let css: string;
  try { css = readFileSync(join(dir, 'fonts.css'), 'utf8'); } catch { return { name: 'Fonts', ok: false, detail: 'not downloaded yet', fix: 'npm run setup (or npm run fonts)' }; }
  const faces = css.match(/@font-face/g)?.length ?? 0;
  if (!faces) return { name: 'Fonts', ok: false, detail: 'fonts.css is empty: preview and export fall back to the system fonts', fix: 'npm run fonts, once online' };
  const missing = named.filter((n) => !existsSync(join(dir, 'files', n)));
  if (missing.length) return { name: 'Fonts', ok: false, detail: `${missing.join(', ')} missing: the letters of 3D logos become flat cut-outs`, fix: 'npm run fonts, once online' };
  // a family added after the last download (the caption looks' fonts, 2026-11-05): its words fall back to another font
  const absent = families.filter((f) => !new RegExp(`font-family:\\s*['"]?${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?\\s*;`).test(css));
  return absent.length ? { name: 'Fonts', ok: false, detail: `${absent.join(', ')} missing: captions and blocks that use them get another font`, fix: 'npm run fonts, once online' }
    : { name: 'Fonts', ok: true, detail: `apps/player/public/fonts (${faces} faces)` };
}
/** the font families the plugins load from Google Fonts ('Noto Sans TC:wght@500' → Noto Sans TC) */
async function googleFamilies(): Promise<string[]> {
  const { plugins } = await import('@tellcut/plugins');
  return [...new Set(plugins.flatMap((p) => p.fonts ?? []).flatMap((f) => (typeof f === 'string' ? [f.split(':')[0]] : [])))];
}
/** the font files the plugins keep under their own name (FontSpec.file) */
async function namedFonts(): Promise<string[]> {
  const { plugins } = await import('@tellcut/plugins');
  return plugins.flatMap((p) => p.fonts ?? []).flatMap((f) => (typeof f !== 'string' && f.file ? [f.file] : []));
}

/** the player build's row: media-node's playerBuildStale says why in Chinese, so only whether it is there tells the two apart */
export function playerBuildCheck(stale: string | null, built: boolean): Check {
  if (!stale) return { name: 'Player build', ok: true, detail: 'apps/player/dist' };
  return { name: 'Player build', ok: false, detail: built ? 'older than its source (a block or the engine changed): pictures would come from the old code' : 'not built yet', fix: 'npm run build:player' };
}

/** the editor build's row, the same way (editorBuildStale) */
export function editorBuildCheck(stale: string | null, built: boolean): Check {
  if (!stale) return { name: 'Editor build', ok: true, detail: 'apps/editor/dist' };
  return { name: 'Editor build', ok: false, detail: built ? 'older than its source: the editor page would come from the old code' : 'not built yet', fix: 'npm run build:editor' };
}

export function checkBuilds(): Check[] {
  const built = (app: string) => existsSync(join(TELLCUT_ROOT, 'apps', app, 'dist', 'index.html'));
  return [playerBuildCheck(playerBuildStale(), built('player')), editorBuildCheck(editorBuildStale(), built('editor'))];
}

export function checkChrome(): Check {
  const spec = chromeSpec(), f = locate(spec);
  return f ? { name: 'Google Chrome', ok: true, detail: `${f.path} (${fromLabel[f.from]})` } : { name: 'Google Chrome', ok: false, detail: 'not found', fix: installHint(spec) };
}

/** The status probes use local login state. Never echo account details or send a test prompt. */
export async function checkChatCli(engine: 'codex' | 'claude', login: boolean): Promise<Check> {
  const codex = engine === 'codex', spec = codex ? CODEX : CLAUDE, name = codex ? CODEX_CHECK : CLAUDE_CHECK;
  if (!locate(spec)) return { name, ok: false, detail: 'not found', fix: installHint(spec) };
  if (codex && process.platform === 'win32' && /["%\r\n]/.test(codexCmd()))
    return { name, ok: false, detail: 'invalid TELLCUT_CODEX', fix: 'use the executable path without quotes' };
  const cmd = codex ? shellQuote(codexCmd()) : claudeCmd();
  let version: string;
  try {
    const { stdout } = await runLine(`${cmd} --version`);
    version = stdout.trim().split(/\r?\n/)[0];
    if (!codex && versionAtLeast(version, CLAUDE_MIN_VERSION) === false)
      return { name, ok: false, detail: `${version}: too old, Tellcut needs ${CLAUDE_MIN_VERSION} or later`, fix: 'run claude update in a terminal' };
  } catch { return { name, ok: false, detail: 'does not run', fix: installHint(spec) }; }
  if (!login) return { name, ok: true, detail: version };
  try {
    const { stdout } = await runLine(`${cmd} ${codex ? 'login status' : 'auth status --json'}`);
    if (codex || JSON.parse(stdout).loggedIn === true) return { name, ok: true, detail: `${version} (signed in)` };
  } catch { /* a failed status check can contain private account information */ }
  return { name, ok: false, detail: `${version} (could not confirm sign-in)`, fix: codex ? 'run codex login' : 'run claude and sign in' };
}

/** Either engine is sufficient. The user chooses the engine explicitly in chat. */
export function chatChecks(codex: Check, claude: Check): Check[] {
  if (!codex.ok && !claude.ok) return [{ name: 'Chat engines', ok: false,
    detail: `Codex CLI ${codex.detail}, Claude Code ${claude.detail}`, fix: `${codex.fix} or ${claude.fix}` }];
  if (!codex.ok) return [{ ...codex, ok: true, warn: `Select Claude Code in chat or ${codex.fix}` }, claude];
  if (!claude.ok) return claude.detail === 'not found' ? [codex]
    : [codex, { ...claude, ok: true, warn: `To use Claude Code, ${claude.fix}` }];
  return [codex, claude];
}

/** The table at the end of setup and doctor. */
export function table(checks: Check[]): string {
  const w = Math.max(...checks.map((c) => [...c.name].reduce((n, ch) => n + (/[⺀-￯]/.test(ch) ? 2 : 1), 0)));
  const pad = (s: string) => s + ' '.repeat(Math.max(0, w - [...s].reduce((n, ch) => n + (/[⺀-￯]/.test(ch) ? 2 : 1), 0)));
  const next = (s: string) => `\n  ${' '.repeat(w)}  → ${s}`;
  const lines = checks.map((c) => `${!c.ok ? '✗' : c.warn ? '!' : '✓'} ${pad(c.name)}  ${c.detail}${!c.ok && c.fix ? next(c.fix) : ''}${c.ok && c.warn ? next(c.warn) : ''}`);
  const bad = checks.filter((c) => !c.ok).length, warned = checks.filter((c) => c.ok && c.warn).length;
  const also = warned ? ` (and see the ${warned === 1 ? 'warning' : 'warnings'} marked !)` : '';
  return [...lines, '', bad ? `${bad} ${bad === 1 ? 'item needs' : 'items need'} fixing (do what follows each →, then run this again)` : `All set${also}: npm run server, then open http://127.0.0.1:5174/editor/`].join('\n');
}

/** English names of the providers Tellcut has (media-node's labels are Chinese) */
const PROVIDER_EN: Record<string, string> = {
  edge: 'edge-tts (Microsoft online voices)',
  elevenlabs: 'ElevenLabs (online voices, needs an API key)',
  'faster-whisper': 'faster-whisper (local CPU)',
  mediapipe: 'MediaPipe face landmarks (local CPU)',
  windows: 'Windows built-in OCR',
  macos: 'macOS built-in text recognition',
  fake: 'test stand-in',
};
export const providerLabel = (p: Pick<Provider, 'id' | 'label'>) => PROVIDER_EN[p.id] ?? english(p.label) ?? p.id;
/** A provider's check in English: its own English (ProviderStatus.en); without one (a check that threw, a provider from before
 *  it had English) its words only when they read in English (a system error), and a fix that does not points at the list. */
export function providerStatus(s: Pick<ProviderStatus, 'detail' | 'install' | 'en'>): { detail?: string; fix?: string } {
  return { detail: s.en?.detail ?? english(s.detail), fix: s.install ? s.en?.install ?? english(s.install) ?? 'npm run providers -- --all' : undefined };
}

/** A provider's own check as a row (the face detection and text recognition of toolkit phase 5). */
export async function providerCheck(name: string, p: Provider): Promise<Check> {
  const s = await p.check().catch((e: Error) => ({ ok: false, detail: e.message.slice(0, 100), install: undefined, version: undefined }));
  const { detail, fix } = providerStatus(s);
  const head = `${providerLabel(p)}${s.version ? ` v${s.version}` : ''}`;
  return { name, ok: s.ok, detail: detail ? `${head}: ${detail}` : s.ok ? head : `${head}: does not work`, fix };
}

/** Every check doctor runs, in the order a newcomer fixes them. */
export async function allChecks(o: { whisperModel: string; login?: boolean }): Promise<Check[]> {
  const login = o.login ?? true;
  const [ffmpeg, uv, codex, claude] = await Promise.all([checkFfmpeg(), checkUv(), checkChatCli('codex', login), checkChatCli('claude', login)]);
  const python = await checkPython();
  const config = loadProvidersConfig();
  const [faces, ocr, named, families] = await Promise.all([providerCheck('Face detection', facesProvider(config)), providerCheck('Text recognition', ocrProvider(config)), namedFonts().catch(() => []), googleFamilies().catch(() => [])]);
  return [checkPlatform(), checkNode(), checkNpm(), uv, ...ffmpeg, python, checkWhisperModel(o.whisperModel), faces, ocr, checkFonts(undefined, named, families), ...checkBuilds(), checkChrome(), ...chatChecks(codex, claude)];
}
