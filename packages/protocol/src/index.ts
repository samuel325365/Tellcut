// What travels between the Tellcut server, the editor, the player and the Node side that drives it (review B3): the types,
// constants and few pure functions both ends share, one definition each, so the two ends cannot drift.
import type { BlockCategory, ComboPlacement, Op, ParamDef, Project, SfxCategory, Transform } from '@tellcut/engine';

// ---------------------------------------------------------------- chat (spec 2026-10-16-in-editor-chat §3)
/** what a tool line says, as a code the page words in its language; `label` stays the Chinese text for old pages and old threads */
export type ToolVerb = 'run' | 'read' | 'write' | 'list' | 'denied';
export type ChatTool = { kind: 'run' | 'read' | 'write' | 'denied' | 'other'; label: string; detail: string; verb?: ToolVerb; arg?: string };
/** the home note "this conversation moved to project…", as facts the page words itself (`text` stays the Chinese note) */
export interface MovedNotice { kind: 'moved'; project: string; name: string; others: Array<{ id: string; name: string }> }
/** a reply rebuilt from Claude Code's own log after a server restart (`text` ends with the Chinese note) */
export interface RecoveredNotice { kind: 'recovered' }
export type ChatNotice = MovedNotice | RecoveredNotice;
/** why a turn failed, as a code the page words in its language (err.<code>, like an HTTP error's code); `error` stays the
 *  Chinese words for old pages and old threads, `detail` is the raw cause (a message, an exit code). A failure with no code
 *  (the end of claude's stderr, its own error text) has only `error`, as it came. */
export type ChatErrorCode = 'chat.notFound' | 'chat.notLoggedIn' | 'chat.startFailed' | 'chat.saveFailed' | 'chat.exited' | 'chat.busy';
export type ChatEngine = 'codex' | 'claude';
export const DEFAULT_CHAT_ENGINE: ChatEngine = 'codex';
export const CODEX_CHAT_MODEL = 'gpt-6.3-astra';
/** Token buckets are disjoint. Reasoning is a subset of output. Cost is an API equivalent in USD,
 *  either calculated from the rate card or supplied by the CLI. A missing value is unknown. */
export interface Usage {
  input: number; cacheWrite: number; cacheRead: number; output: number; cost?: number;
  engine?: ChatEngine; model?: string; reasoning?: number; costKind?: 'estimated' | 'reported';
}
export type ChatStatus = 'done' | 'stopped' | 'interrupted' | 'error';
export type ChatEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool'; tool: ChatTool }
  /** a home turn's `npm run new` has made this project (the turn goes on): the home page lists it now */
  | { type: 'project'; id: string }
  /** moved: the home conversation went on in this new project's chat */
  | { type: 'done'; status: ChatStatus; text: string; error?: string; code?: ChatErrorCode; detail?: string; usage?: Usage; moved?: string; engine?: ChatEngine };
/** preset: on a user message, the preset it was sent with (spec 2026-10-23-presets-and-languages §6.1);
 *  auto: a message the server sent by itself (its text is for the agent; the page shows its own words): the analysis is over,
 *  -partial when part of it failed */
export interface ChatMessage { role: 'user' | 'assistant'; text: string; time: string; tools?: ChatTool[]; status?: ChatStatus; error?: string; code?: ChatErrorCode; detail?: string; usage?: Usage; preset?: PresetChoice; notice?: ChatNotice; auto?: 'analysis' | 'analysis-partial'; engine?: ChatEngine }
/** `spent`: Claude Code's running cost of the session `spentIn` (it reports the whole session's total, resumes included):
 *  what is left after taking it off is the turn's own price */
/** `sources`: the outside sources the user ticked in the chat's API menu (spec 2026-10-24-api-picker §3); absent: none */
/** `lang`: the page language of the user's last message, for the messages the server sends by itself */
export interface ChatThread {
  sessionId: string; started: boolean; messages: ChatMessage[]; spent?: number; spentIn?: string;
  sources?: string[]; lang?: Lang; engine?: ChatEngine; promptVersion?: string;
  /** codex exec resume emits cumulative usage. Keep the last successful reading for this session only. */
  codexTotals?: Pick<Usage, 'input' | 'cacheWrite' | 'cacheRead' | 'output' | 'reasoning'>;
}
/** the words and steps of a reply still running (a leftover claude's are not known: empty) */
export interface ChatRunning { text: string; tools: ChatTool[] }
/** GET /api/chat/:thread: the thread as saved, the reply still running, and what of the project's footage is being analysed now,
 *  in Chinese words (`analyzing`) and as facts the page words itself (`analysis`); both null when nothing is (and on the home chat) */
export interface ChatThreadView { thread: ChatThread; running: ChatRunning | null; analyzing: string | null; analysis: AnalysisState | null }

// ---------------------------------------------------------------- presets (spec 2026-10-23-presets-and-languages §3)
export type Lang = 'zh' | 'en' | 'ja';
export type L10n<T = string> = Partial<Record<Lang, T>>;
/** the text in `lang`, else English, else Chinese */
export function pickText<T>(x: L10n<T> | undefined, lang: Lang): T | undefined { return x?.[lang] ?? x?.en ?? x?.zh; }
export interface PresetStyleInfo { id: string; name: L10n; desc: L10n; custom?: boolean }
/** `hint`: the tooltip of the option */
export interface PresetOptionInfo { id: string; name: L10n; hint?: L10n }
/** a field of a preset's form (spec 2026-10-24-custom-preset §3): it starts on auto (no option); `seconds`: the user may type a length
 *  of their own; `group`: the heading it sits under (fields next to each other with the same one share it); `autoHint`: the tooltip of its Auto */
export interface PresetFieldInfo { id: string; name: L10n; hint?: L10n; autoHint?: L10n; group?: L10n; seconds?: boolean; options: PresetOptionInfo[] }
/** what the home page shows of a preset (its prompts stay on the server); `sources`: the outside sources (API menu ids) the menu
 *  ticks when the preset is picked; `length` (seconds, shortest and longest) and `ratios` (`9:16`…): what `check` compares the film with */
export interface PresetInfo {
  id: string; order: number; mine: boolean; color: string; name: L10n; summary: L10n; fit: L10n<string[]>; facts: L10n<string[]>;
  styles: PresetStyleInfo[]; sources: string[]; poster: string | null; preview: string | null; length?: [number, number]; ratios?: string[];
  /** the dialog's form, and style lines the user may put into the chat box */
  fields: PresetFieldInfo[]; examples: L10n[];
  /** a preset of the user's own (spec 2026-10-29-my-library §3.6): what it does, point by point (the agent's English stays on
   *  the server), and what it brings along */
  points?: string[]; uses?: PresetUses;
}
/** what a preset of the user's own brings: the theme's fonts and colours, a music style and blocks of My blocks (`gone`: deleted there since) */
export interface PresetUses { fonts: string[]; colors: string[]; score?: { slug: string; name: string; gone: boolean }; blocks: Array<{ slug: string; name: string; thumb: string | null; gone: boolean }> }
/** a folder of projects/_presets/my-* that does not read as a preset (a hand-edited preset.md, a save cut short): GET /api/presets
 *  lists it apart, with why, so the home page can still delete it */
export interface BrokenPresetInfo { id: string; error: string }
/** the preset a message was sent with, the styles ticked in its dialog and the options set in its form (none set: no `fields`) */
export interface PresetChoice { id: string; styles: string[]; fields?: Record<string, string> }

// ---------------------------------------------------------------- outside sources (spec 2026-10-24-api-picker §3)
/** a group of the chat's API menu */
export type SourceCategory = 'media' | 'sound' | 'map' | 'fandom' | 'knowledge';
export const SOURCE_CATEGORIES: SourceCategory[] = ['media', 'sound', 'map', 'fandom', 'knowledge'];
/** why a source cannot be used: not switched on, its key missing, found broken, not ticked in this conversation, no adapter */
export type SourceReason = 'no-adapter' | 'off' | 'key' | 'broken' | 'unpicked';
/** one row of GET /api/sources */
export interface SourceInfo {
  id: string; label: string; category: SourceCategory; kinds: string[];
  /** it answers `assets data` questions */
  data: boolean; unofficial: boolean; available: boolean; reason?: SourceReason;
  /** the environment variable its key may come from */
  keyEnv?: string;
  /** where a key is asked for (only while it has none): the API menu links it next to its key box */
  keyUrl?: string;
}
/** POST /api/sources/:id/key: kept; tried false when the source could not be reached to try it (detail says why) */
export interface SourceKeySaved { ok: true; tried: boolean; detail?: string }

// ---------------------------------------------------------------- jobs (spec §6.2)
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export interface JobInfo {
  id: string; kind: string; project: string; label: string; status: JobStatus; progress: number; message: string; log: string[];
  result?: unknown; error?: string; created: number; started?: number; finished?: number;
  /** a failure the editor words in its language (err.<code>), and each effect file's own one when the project's effects did not load */
  code?: string; params?: Record<string, string | number>; issues?: Array<{ path: string; message: string; code?: string; params?: Record<string, string | number> }>;
}
export const isTerminal = (s: JobStatus) => s === 'done' || s === 'failed' || s === 'cancelled';

// ---------------------------------------------------------------- analysis and import (media.ts, import.ts)
/** POST /api/projects/:id/analyze (202): the basic analyses the page waits for (`jobs`, labelled by source id) and the
 *  sheets, transcripts and music beats after them (`extras`), the ones already running included; the sources whose file is
 *  not there (`missing`); and the sources whose basic analysis failed before on the file as it is now and is not tried again
 *  (`failed`; ?retry=1 forgets those failures) */
export interface AnalyzeResult { jobs: JobInfo[]; missing: string[]; extras: JobInfo[]; failed: string[] }
/** a file an import (or `npm run new`) left out, and why: `code` + `params` for the editor to word it (err.<code>), `message` in
 *  English for the CLI */
export interface ImportSkip { path: string; code: 'import.notFound' | 'import.notMedia' | 'import.failed' | 'import.url' | 'import.unreadable'; params?: Record<string, string>; message: string }
/** one import's answer: entries for project.json (named like `npm run new` names them; the editor adds them), the files left out
 *  and those already in the project; `others`: files in the folders that are no video, photo or sound (counted, not listed) */
/** at most this many media files in one import (a whole drive picked by mistake, or dropped, is refused before anything is read or copied) */
export const IMPORT_MAX = 200;
/** what a file is by its name alone: the server's import and a file dropped on the editor use the same lists */
const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm']);
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
const AUDIO_EXT = new Set(['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg']);
export function mediaKindOfName(name: string): 'video' | 'image' | 'audio' | null {
  const base = name.split(/[\\/]/).pop() ?? '', dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const e = base.slice(dot + 1).toLowerCase();
  return VIDEO_EXT.has(e) ? 'video' : IMAGE_EXT.has(e) ? 'image' : AUDIO_EXT.has(e) ? 'audio' : null;
}
/** `lengths`: each sound's length in seconds (from its probe), so the editor can place a dropped one before analysis */
export interface ImportResult { sources: Record<string, Project['sources'][string]>; media: Record<string, { path: string }>; skipped: ImportSkip[]; same: Array<{ path: string; id: string }>; others?: number; lengths?: Record<string, number> }
/** a line of POST /api/projects/:id/import's NDJSON: progress per file, then the result or why it failed */
export type ImportEvent =
  | { progress: number; total: number }
  | ({ done: true } & ImportResult)
  | { error: string; code: 'import.failed'; params: { why: string } };

// ---------------------------------------------------------------- deleting a project (delete.ts)
/** why a project cannot be deleted now: the Chinese words, and the code the page words them from (err.<code>) */
export interface BusyCode { code: string; params?: Record<string, string> }
/** GET /api/projects/:id/delete-preview: what deleting it takes with it; `busy`: why it cannot go now, null when it can */
export interface DeletePreview { videos: number; fx: number; busy: string | null; busyCode?: BusyCode }

/** the catalog's and the gallery's group name for each plugin (and for a project's own fx) */
export const PLUGIN_GROUP: Record<string, string> = {
  core: '內建', common: '共用積木（吃專案 theme）', fx: '本專案自己的 fx', mine: '我的積木（先 library use 複製進專案）',
};

/** the groups of the shared blocks (ItemType.category), in catalog order */
export const BLOCK_CATEGORY: Record<BlockCategory, string> = {
  caption: '字幕', title: '標題', text: '大字', chapter: '章節、編號與標籤', card: '資訊卡、清單與收據', number: '數字與計量', travel: '地圖、路線與旅程',
  frame: '版面與相框（影片在框裡播）', photo: '相片與卡片', phone: '手機與 App 畫面', mark: '貼圖與標記', background: '背景（墊在影片下）', look: '調色與質感（疊在影片上）',
  moment: '轉場、懸念與片尾',
};
/** the groups of the shared sound effects (SfxType.category), in catalog and gallery order */
export const SFX_CATEGORY: Record<SfxCategory, string> = {
  alert: '提示、對錯與警報', chime: '叮鈴、獎勵與旋律', hit: '撞擊、落地與彈跳', move: '移動、轉場與機器', paper: '紙、筆、相機與打字', life: '廚房與生活',
};

/** the same groups in English, for the block index of guides/workflow.md (the agents' prompt is English) */
export const BLOCK_CATEGORY_EN: Record<BlockCategory, string> = {
  caption: 'Captions', title: 'Titles', text: 'Big text', chapter: 'Chapters, numbers and tags', card: 'Info cards, lists and receipts', number: 'Numbers and meters',
  travel: 'Maps, routes and journeys', frame: 'Layouts and frames (the video plays inside)', photo: 'Photos and cards', phone: 'Phone and app screens',
  mark: 'Stickers and marks', background: 'Backgrounds (under the video)', look: 'Grades and textures (over the video)', moment: 'Transitions, suspense and endings',
};
export const SFX_CATEGORY_EN: Record<SfxCategory, string> = {
  alert: 'Alerts, right and wrong, alarms', chime: 'Chimes, rewards and melodies', hit: 'Hits, landings and bounces', move: 'Movement, transitions and machines',
  paper: 'Paper, pens, cameras and typing', life: 'Kitchen and everyday life',
};

export * from './handles.ts';
export * from './search.ts';
export * from './templates.ts';
export * from './upload.ts';

/** the steps of a source's analysis (job messages), in words */
export const ANALYSIS_STEPS: Record<string, string> = { proxy: '代理檔', thumbs: '縮圖', cuts: '場景', peaks: '聲音波形', sheets: '縮圖總覽', burned: '燒字偵測', transcript: '逐字稿' };
/** What a project's analysis jobs are doing, as facts: per running job its source, step code and minutes; how many wait. null when nothing is. */
export interface AnalysisState { running: Array<{ label: string; step: string; mins: number }>; queued: number }
export function analysisState(jobs: JobInfo[], now = Date.now()): AnalysisState | null {
  const live = jobs.filter((j) => (j.kind === 'analyze' || j.kind === 'extras') && !isTerminal(j.status));
  if (!live.length) return null;
  const running = live.filter((j) => j.status === 'running').map((j) => ({
    label: j.label, step: j.message || (j.kind === 'analyze' ? 'basic' : 'extras'), mins: j.started ? Math.floor((now - j.started) / 60000) : 0 }));
  return { running, queued: live.length - running.length };
}
/** One line for what a project's analysis jobs are doing ("03：逐字稿（已 12 分鐘）；還有 2 項排隊"), null when nothing is. */
export function analysisStatus(jobs: JobInfo[], now = Date.now()): string | null {
  const a = analysisState(jobs, now);
  if (!a) return null;
  const words = (step: string) => ANALYSIS_STEPS[step] ?? (step === 'basic' ? '基本分析' : step === 'extras' ? '縮圖總覽與逐字稿' : step);
  const running = a.running.map((j) => `${j.label}：${words(j.step)}（已 ${j.mins} 分鐘）`);
  return [...running, ...(a.queued ? [`還有 ${a.queued} 項排隊`] : [])].join('；');
}

// ---------------------------------------------------------------- proposals (spec 2026-10-15-proposals-magnetic §3)
export type ProposalStatus = 'pending' | 'accepted' | 'rejected' | 'stale';
export interface Proposal { id: string; label: string; created: string; base: string; ops: Op[]; status: ProposalStatus; reason?: string; summary?: string[]; warnings?: string[] }
/** how the editor closed a proposal */
export type ProposalOutcome = Exclude<ProposalStatus, 'pending'>;

// ---------------------------------------------------------------- the live link (live.ts: SSE per open project)
export type LiveEvent =
  /** on connecting: the proposal waiting, if any */
  | { type: 'hello'; proposal: Proposal | null }
  /** a new proposal, or none any more (`outcome`: how the editor closed it) */
  | { type: 'proposal'; proposal: Proposal | null; outcome?: ProposalOutcome }
  /** project.json changed: written outside the server, or saved by another tab (`by`: that page's id) */
  | { type: 'changed-on-disk'; by?: string }
  /** the project's fx folder changed; `fx`: its stamp now (fxState), so the tab that wrote it does not load it twice */
  | { type: 'fx-changed'; fx: string }
  /** the command line asks the open editor (the newest tab) to accept or reject the proposal `id` */
  | { type: 'accept-request' | 'reject-request'; id: string };

// ---------------------------------------------------------------- the embedded player (spec §2.3, plus 'boot')
/** crop mode: which clip, and which crop — its first frame, its last, or a keyframe by index */
export type CropSel = { itemId: string; which: 'from' | 'to' | number };
/** words the preview shows by itself, in the editor's UI language (the player has no dictionaries) */
export interface PlayerTexts { textInPanel: string }
export type EditorMsg =
  | { type: 'texts'; texts: PlayerTexts }
  | { type: 'load'; project: unknown } | { type: 'patch'; project: unknown }
  | { type: 'seek'; t: number } | { type: 'play'; from: number } | { type: 'pause' }
  | { type: 'cropMode'; sel: CropSel | null }
  | { type: 'quality'; value: 'full' | 'draft' }
  | { type: 'select'; itemId: string | null }
  /** a source's media is there now (its analysis finished): the preview asks for its video again */
  | { type: 'mediaReady'; source: string };
/** the preview tools' messages (picking, moving and editing items on the preview) */
export type ToolMsg =
  | { type: 'pick'; itemId: string | null }
  | { type: 'transformChange'; itemId: string; transform: Transform; final: boolean }
  | { type: 'paramEdit'; itemId: string; key: string; value: string };
/** message: the player's own words, shown when the editor has no text for the code; code + params: the editor words it in
 *  its language (err.<code>). path: the fx module an fx error is about. */
export interface PlayerError { type: 'error'; itemId?: string; message: string; code?: string; params?: Record<string, string | number>; path?: string }
export type PlayerMsg =
  | { type: 'boot' } | { type: 'ready'; duration: number } | { type: 'time'; t: number }
  | { type: 'ended' } | PlayerError
  | { type: 'level'; db: number }
  | { type: 'cropChange'; itemId: string; which: 'from' | 'to' | number; crop: { x: number; y: number; zoom: number }; final: boolean }
  | { type: 'key'; key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }
  | ToolMsg;

// ---------------------------------------------------------------- the player's render API (window.__tellcut outside embed mode)
// Driven by media-node's openPage (export, check, golden, frames) in headless Chrome; the player sets it, Node reads it.
/** the integrated loudness (LUFS) an export is normalised to when the project gives none (project.meta.loudness) */
export const DEFAULT_LOUDNESS = -14;
/** a box of words on screen, in project pixels; `size` (the type size, px) and `text` only on a box an item reported drawing on a canvas */
export interface TextRect { x: number; y: number; w: number; h: number; size?: number; text?: string }
/** an item's words on screen; `canvas`: reported by the item (ctx.reportText), not DOM text, and judged by the same rules */
export interface TextBox { id: string; rects: TextRect[]; canvas?: true }
/** ready: resolves once the project, its media and fonts are loaded (fps, duration and loudness are the project's after it);
 *  frame(n): draws frame n and waits until it is settled; wav(): renders the mix once and keeps it, giving its format;
 *  wavSlice(): `frames` sample frames of it from `from`, as base64; layout(): the words on screen after the last frame() */
export interface RenderApi {
  ready: Promise<void>; fps: number; duration: number; loudness: number;
  frame(n: number): Promise<void>;
  wav(): Promise<{ channels: number; sampleRate: number; frames: number }>;
  wavSlice(from: number, frames: number): Promise<string>;
  layout(): Promise<TextBox[]>;
}

// ---------------------------------------------------------------- the block gallery (spec 2026-10-17-block-gallery)
export interface GalleryBlock extends CardGround { plugin: string; group: string; type: string; label: string; doc: string; kind: 'scene' | 'overlay'; params: ParamDef[]; needsMedia: boolean;
  /** a BlockCategory key (the core blocks get one in the gallery); none for a sample film's own blocks */
  category?: string;
  /** a golden picture of the block (/api/gallery/thumb/…), when it has one */
  thumb?: string;
  /** engine ItemType.over: the block works on the picture under it, so its preview plays over the gallery's street */
  over?: 'picture';
  /** its named templates (engine ItemType.templates), each with its golden picture when it has one */
  templates?: GalleryBlockTemplate[];
  /** its looks picked by one enum param (engine ItemType.variants), in the options' order */
  variants?: { param: string; list: GalleryBlockVariant[] };
  /** what its card's sample (plugin-common cardSample) is drawn with, sent only when that sample sets params: those params (in
   *  English and Japanese where golden/thumbs.ts has them), its theme, and the source ids it reads a picture from (`stand`, as a
   *  variant's: the preview puts the made-up map there, as the card shows). The preview plays them while nothing is set, so it shows
   *  what the card shows (common.grade's card is one colour throughout, its defaults go back to the original colour); Add to
   *  project still sends only what is set. */
  card?: GalleryBlockCard }
/** a block card's sample as the preview plays it (GalleryBlock.card) */
export interface GalleryBlockCard { params: Record<string, unknown>; local?: { en?: Record<string, unknown>; ja?: Record<string, unknown> }; theme?: Record<string, unknown>; stand?: string[] }
/** One look of a block in the gallery (engine ItemType.variants): picking it is setting `param` to `value`. Its card's picture and
 *  ground come from its golden sample (plugin-common variantCard: over the street for a block marked over), and its preview plays
 *  that sample (variantSample). A project's own block has the names alone. */
export interface GalleryBlockVariant extends CardGround {
  value: string; label: string; doc: string;
  /** its card's picture, when its sample has one */
  thumb?: string;
  /** LookCrop: the part of the picture its small pictures show */
  crop?: LookCrop;
  /** what the preview plays: its sample's params (the picture's own), and in English and Japanese where golden/thumbs.ts has them */
  params?: Record<string, unknown>; local?: { en?: Record<string, unknown>; ja?: Record<string, unknown> };
  /** its sample's theme, and the source ids its sample reads a picture from (the preview stands the gallery's made-up map in for
   *  each, the picture its card shows there: engine blockPreviewProject's `stand`) */
  theme?: Record<string, unknown>; stand?: string[];
}
/** The ground, shape and length the card's picture was drawn with (its sample's `bg`, `wide`, `square`, `len`), so the preview
 *  plays the same: `bg` a CSS background (absent: the preview's plain grey-blue, or the street for a block marked over); `aspect`
 *  a 16:9 or square film (absent: 9:16); `len` the block's length in seconds (absent: the samples' default 3 s), which the preview
 *  plays it for (engine blockPreviewProject's `len`: a 1 s wipe at its own speed, not stretched over 3 s). */
export interface CardGround { bg?: string; aspect?: 'wide' | 'square'; len?: number }
/** a block template in the gallery: its id, names, the params it writes and its golden picture (<block>-tpl-<id>, or that one drawn
 *  over the street for a block marked over) */
export interface GalleryBlockTemplate extends CardGround { id: string; label: string; doc: string; params: Record<string, unknown>; thumb?: string;
  /** LookCrop: the part of the picture its small pictures show */
  crop?: LookCrop }
/** The part of a look's picture its small pictures (the gallery card's strip, the editor's look picker) show: `[x, y, w, h]`, the
 *  left, top, width and height as fractions (0–1) of the frame, for a look that occupies only a small part of it (where its picture
 *  differs from the block's other looks': apps/server content-box.ts). Absent: the whole picture. The large pictures (the card's own,
 *  the preview, the detail) always show the whole frame; the English and Japanese copies of the picture take the same crop. */
export type LookCrop = [number, number, number, number];
export interface GallerySfx { plugin: string; type: string; label: string; doc: string; params: ParamDef[];
  /** an SfxCategory key; none for a sample film's own sounds */
  category?: string }
export interface GalleryStyle { id: string; label: string; doc: string; defaults: { bpm: number; key: string }; origin: 'built-in' | 'library' }
export interface GalleryRecipe { id: string; label: string; doc: string; notes: string[]; example: unknown }
/** a caption template (common.caption's CAP-xx): its id, names, the parameters it sets and its golden picture */
export interface GalleryCaption { id: string; label: string; doc: string; params: Record<string, unknown>; thumb?: string }
/** one layer of a combo in the gallery: its name in the combo, a picture block (from a template or not), a sound or the clip's
 *  shake, and its offset from the moment and length in seconds; `layer`: over the captions (top) or under the video (under) */
export interface GalleryComboPart { name: string; kind: 'effect' | 'sfx' | 'shake'; type?: string; template?: string; at: number; len: number; layer?: 'top' | 'under' }
/** a combo (engine combos.ts, CMB-xx): its handle, names, layers and the golden pictures of its sample combo-<id>, in time order
 *  (start, peak, end); `layers`: what placing it makes (expandCombo, templates applied) and `plugins` the ones their types are in,
 *  for its live preview (engine comboPreviewProject); `ending`: it ends the film (closing) */
export interface GalleryCombo { id: string; handle?: string; label: string; doc: string; parts: GalleryComboPart[]; frames: string[]; ending?: true;
  layers?: ComboPlacement[]; plugins?: string[] }
/** a clip effect's card (CLIP_FX, the ones with a preview): its key and the golden picture of its sample clip-<…> */
export interface GalleryClip { key: string; thumb: string }
export type GalleryRecording = { tab: 'sfx' | 'styles'; name: string; style: string; url: string };
export interface GalleryIndex { recordings?: GalleryRecording[]; blocks: GalleryBlock[]; sfx: GallerySfx[]; styles: GalleryStyle[]; recipes: GalleryRecipe[]; captions?: GalleryCaption[]; titles?: GalleryCaption[]; combos?: GalleryCombo[];
  clips?: GalleryClip[] }

// ---------------------------------------------------------------- the user's own library (spec 2026-10-29-my-library)
/** where an entry was saved from: the project's id and file, and the project's name now (absent when the project is gone) */
export interface LibraryFrom { project: string; file: string; name?: string }
/** one card of My blocks: a block of a saved entry; `main`: the entry's module (its preview loads it); `group`: the entry's
 *  other blocks (saved, renamed apart, deleted together); `thumb`: its picture, null until drawn */
export interface LibraryBlockInfo { slug: string; type: string; name: string; desc: string; category?: string; kind: 'scene' | 'overlay'; params: ParamDef[];
  main: string; thumb: string | null; from: LibraryFrom; savedAt: string; version: string; group: string[]; theme?: unknown }
export interface LibraryStyleInfo { slug: string; id: string; name: string; desc: string; defaults: { bpm: number; key: string }; from: LibraryFrom; savedAt: string }
/** what a button asks of the agent along with the message (spec 2026-10-29-my-library): the server words it for the agent */
export type ChatTask =
  | { kind: 'library-save'; type: string; name: string; desc: string; category?: string }
  | { kind: 'preset-draft' }
  | { kind: 'library-edit'; slug: string; type: string; request: string };
/** a caption template of the user's own (spec 2026-11-04-caption-styles §8): a caption's look under a name */
export interface LibraryCaptionInfo { slug: string; name: string; desc: string; params: Record<string, unknown>; savedAt: string }
export interface LibraryIndex { blocks: LibraryBlockInfo[]; styles: LibraryStyleInfo[]; captions?: LibraryCaptionInfo[]; titles?: LibraryCaptionInfo[] }
/** a project and the library: its copies of entries (`outdated`: the library has a newer one; `gone`: deleted there), the
 *  files and style ids already saved from it (★), and its own music styles (to save with ☆) */
export interface ProjectLibraryInfo { links: Array<{ slug: string; file: string; types: string[]; outdated: boolean; gone: boolean }>; savedFiles: string[]; savedStyles: string[];
  styles: Array<{ id: string; label: string; file: string }> }
/** what deleting an entry touches: the projects with a copy (they keep it) and the presets of the user's naming it */
export interface LibraryUsage { projects: number; presets: string[] }
/** the save dialog's look before saving (POST …?dry=1) */
export interface LibrarySavePreview { dry: true; files: string[]; skipped: string[]; group: string[]; conflict: { slug: string; name: string; types: string[] } | null }
