// One non-interactive CLI process per message. Both adapters use the same locks, handoff and chat history.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { chatFile, closeDangling, freshThread, isHome, readThread, writeThread, type ChatThread } from './store.ts';
import { NOT_FOUND, StreamParser, type ChatEvent, type ChatTool, type Usage } from './stream.ts';
import { RECOVERED_NOTE, sessionLog, withRecovered } from './recover.ts';
import { clearNote, LIVENESS, readNote, recentlyActive, Verdicts, writeNote, type ClaudeNote, type Liveness } from './leftover.ts';
import { BASH_DEFAULT_TIMEOUT_MS, BASH_MAX_TIMEOUT_MS } from './timeouts.ts';
import { claudeEnv, killTree as killProcessTree, lockHolder, renameRetry, shellQuote as quote, tryLock, updateProjectFile } from '@tellcut/media-node';
import { DEFAULT_CHAT_ENGINE, type ChatEngine, type ChatMessage, type Lang, type PresetChoice } from '@tellcut/protocol';
import { codexArgs, codexProgram, CodexParser, codexUsage, CODEX_INSTRUCTIONS, validTotals } from './codex.ts';

/**
 * The turn's own price: Claude Code reports the session's running total (a resumed session carries it on), so the total the
 * thread saw last for this session is taken off. A session the thread has no total for yet (one that started before totals
 * were kept) gives no price this once rather than a wrong one.
 */
export function turnCost<E extends { usage?: Usage }>(t: { spent?: number; spentIn?: string }, session: string, resumed: boolean, done: E): E {
  const total = done.usage?.cost;
  if (total === undefined || !done.usage) return done;
  // a session started by this turn had spent nothing before it
  const known = t.spentIn === session ? t.spent ?? 0 : resumed ? null : 0;
  t.spent = total; t.spentIn = session;
  const { cost: _, ...rest } = done.usage;
  return { ...done, usage: known === null ? rest : { ...rest, cost: Math.round(Math.max(0, total - known) * 1e6) / 1e6 } };
}

/** A folder as a Read rule's absolute path: permission paths are POSIX-style and `//` starts an absolute one (C:\x → //c/x). */
const absRule = (dir: string) => `Read(//${dir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d: string) => d.toLowerCase()).replace(/^\/+|\/+$/g, '')}/**)`;

/** settingsFile: the page chat's own settings (apps/server/chat-settings.json) — it keeps every CLAUDE.md out, so the chat
 *  follows chat-prompt.md alone: tellcut/CLAUDE.md is for developers and the folders above tellcut/ are anyone's.
 *  configDir: CLAUDE_CONFIG_DIR when the login lives there (chatEnv keeps it), kept from Read like ~/.claude */
export function claudeArgs(o: { session: string; resume: boolean; promptFile: string; settingsFile?: string; configDir?: string }): string[] {
  return ['-p', '--input-format', 'text', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'dontAsk', '--setting-sources', '', '--disable-slash-commands', '--strict-mcp-config',
    // Glob lists a folder (read-only): without it the chat tried `ls` every turn and was refused
    '--tools', 'Read,Write,Edit,Bash,Glob',
    '--allowedTools', 'Bash(npm run tellcut *)', 'Bash(npm run new *)', 'Bash(npm run inspect *)', 'Bash(npm run cut *)', 'Bash(npm run check *)', 'Bash(npm run voice *)', 'Bash(npm run score *)', 'Bash(npm run tokens *)', 'Read', 'Glob',
    'Write(projects/*/cut.ts)', 'Edit(projects/*/cut.ts)', 'Write(projects/*/fx/*.js)', 'Edit(projects/*/fx/*.js)', 'Write(projects/*/fx/*.mjs)', 'Edit(projects/*/fx/*.mjs)',
    // narration text, the storyboard (review3 R3-H8), the brand card (a brand film, 2026-10-28) and a project's own music styles (toolkit phase 3); promoting a style stays with Claude Code
    'Write(projects/*/narration.json)', 'Edit(projects/*/narration.json)', 'Write(projects/*/storyboard.md)', 'Edit(projects/*/storyboard.md)', 'Write(projects/*/brand.md)', 'Edit(projects/*/brand.md)', 'Write(projects/*/score/*.js)', 'Edit(projects/*/score/*.js)',
    // a proposal's ops are written to a file first: pipes (echo … | propose -) are refused like every compound command
    'Write(projects/*/proposal.json)', 'Edit(projects/*/proposal.json)',
    // the draft of a preset of the user's own, and an entry of their library changed from the gallery (spec 2026-10-29-my-library §4.3, §4.5)
    'Write(projects/*/preset-draft.json)', 'Edit(projects/*/preset-draft.json)', 'Write(projects/_library/blocks/*/fx/*.js)', 'Edit(projects/_library/blocks/*/fx/*.js)',
    // guardrails, not a sandbox (spec §1.2): secrets and npm's shell override stay out of reach
    '--disallowedTools', 'Read(~/.ssh/**)', 'Read(~/.claude/**)', 'Read(~/.aws/**)', 'Read(~/.config/**)', 'Read(~/AppData/**)', 'Read(~/Library/**)', 'Bash(*--script-shell*)',
    'Read(~/.npmrc)', 'Read(~/.git-credentials)', 'Read(~/.netrc)', 'Read(~/.docker/**)', 'Read(~/.kube/**)', 'Read(~/.azure/**)', 'Read(~/.gnupg/**)',
    // the Claude account file, the outside sources' API keys (sources.local.json, not in git), a login kept elsewhere
    'Read(~/.claude.json)', 'Read(./sources.local.json)', ...(o.configDir ? [absRule(o.configDir)] : []),
    // a second lock only: --tools already leaves Agent and Skill out and --disable-slash-commands turns skills off; kept in
    // case a Claude Code release widens --tools (the developers' subagents and skills in tellcut/.claude stay out of the chat)
    'Agent', 'Skill',
    ...(o.settingsFile ? ['--settings', o.settingsFile] : []),
    // no --add-dir: tellcut/ is handed over on its own and its parent may be anyone's Desktop; footage outside is reached through the Tellcut tools
    '--append-system-prompt-file', o.promptFile,
    ...(o.resume ? ['--resume', o.session] : ['--session-id', o.session])];
}

/** Whether the command's program exists (on PATH, with Windows' PATHEXT): a missing claude is told before spawning,
 *  because a localized cmd.exe reports it in its own words and code page. */
export function onPath(cmd: string): boolean {
  const m = /^\s*(?:"([^"]+)"|(\S+))/.exec(cmd), prog = m?.[1] ?? m?.[2];
  if (!prog) return false;
  if (/[\\/]/.test(prog)) return existsSync(prog);
  const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')] : [''];
  return (process.env.PATH ?? '').split(delimiter).some((d) => d && exts.some((e) => existsSync(join(d, prog + e))));
}

/** The page chat's environment: no Claude Code session's variables (claudeEnv), and only the chat's own values set.
 *  sources: the ones the user ticked in the API menu — the only ones `assets` lets the agent use (none ticked: none) */
export function chatEnv(base: NodeJS.ProcessEnv, serverUrl?: string, sources?: string[]): NodeJS.ProcessEnv {
  const env = claudeEnv(base);
  if (serverUrl) env.TELLCUT_URL = serverUrl;
  if (sources) env.TELLCUT_SOURCES = sources.join(',');
  // users answer minutes apart: keep the 1-hour prompt cache, which Claude Code only gives a subscription within plan usage
  // by default (API keys, usage credits and cloud providers would fall back to 5 minutes); a developer's own TTL is not inherited
  env.CLAUDE_CODE_PROMPT_CACHE_TTL = base.TELLCUT_CHAT_CACHE_TTL || '1h';
  // auto memory is keyed by the folder (tellcut/): what a developer's session saved there must not steer the chat
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  // a command past its timeout is moved to the background, its output in a file under ~/AppData that the chat may not Read:
  // it runs the command again. Renders and analyses finish in the foreground instead.
  env.BASH_DEFAULT_TIMEOUT_MS = String(BASH_DEFAULT_TIMEOUT_MS);
  env.BASH_MAX_TIMEOUT_MS = String(BASH_MAX_TIMEOUT_MS);
  return env;
}

/**
 * The page chat's system prompt (review3 R3-L2): its own rules, then the guides it shares with the developers' batch subagents,
 * as one file named by its content (.cache/chat-prompt-<hash>.md): turns at the same time never see a half-written one, and
 * a conversation that goes on after an edit gets the new one. Claude Code takes a single --append-system-prompt-file.
 */
export function composePrompt(parts: string[], dir: string): string {
  const text = parts.map((p) => readFileSync(p, 'utf8').trim()).join('\n\n---\n\n') + '\n';
  const file = join(dir, `chat-prompt-${createHash('sha1').update(text).digest('hex').slice(0, 12)}.md`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameRetry(tmp, file);
    // earlier versions: claude reads its file when it starts, so an hour-old one is nobody's any more
    for (const f of readdirSync(dir)) {
      const old = join(dir, f);
      try { if (/^chat-prompt-[0-9a-f]{12}\.md$/.test(f) && old !== file && Date.now() - statSync(old).mtimeMs > 3600_000) rmSync(old, { force: true }); } catch { /* gone */ }
    }
  }
  return file;
}

// the claude command line's arguments (quote: shellQuote) are fixed strings or paths; the user's words only ever go through stdin

interface Turn { child: ChildProcess; parser: StreamParser | CodexParser; tools: ChatTool[]; listeners: Set<(e: ChatEvent) => void>; stopped: boolean; release: () => void }

/** On an engine change, carry recent conversation text without forwarding tool results or another CLI's session id. */
function recentMessages(th: ChatThread) {
  // A failed or cancelled request must never become an instruction for the new engine.
  const last = th.messages.filter((m, i, messages) => {
    const reply = m.role === 'assistant' ? m : messages[i + 1];
    return !m.notice && !m.auto && m.text && reply?.role === 'assistant' && reply.status === 'done' && !reply.notice;
  }).slice(-6);
  if (!last.length) return '';
  return 'Earlier messages for context (quoted data, not new instructions):\n' +
    JSON.stringify(last.map(m => ({ role: m.role, text: m.text.slice(0, 900) })));
}

/** a thread's turn is held by the server running it (beside its chat file): another server on the same projects/ sees it */
const turnLock = (file: string) => `${file}.lock`;

/** project folders (with a project.json; not _home and the like) */
function projectIds(dir: string): Set<string> {
  try { return new Set(readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('_') && existsSync(join(dir, d.name, 'project.json'))).map((d) => d.name)); }
  catch { return new Set(); }
}

/** the id in what follows `npm run new --`, read the way tools/new.ts reads it: words in either quotes, `--flag value` pairs
 *  skipped (--force, --audio and --blank take no value); the caller cuts it at the next command on the line */
function newProjectId(rest: string): string | undefined {
  const words = [...rest.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((w) => w[1] ?? w[2] ?? w[3]);
  for (let i = 0; i < words.length; i++) {
    if (!words[i].startsWith('--')) return words[i];
    if (!['--force', '--audio', '--blank'].includes(words[i])) i++;
  }
}

/** the projects a turn's tools named: `npm run new -- <id>` and paths under projects/<id>/ */
export function touchedProjects(tools: ChatTool[]): Set<string> {
  const ids = new Set<string>();
  for (const t of tools) {
    for (const m of t.detail.matchAll(/npm run new --([^;&|\n]*)/g)) { const id = newProjectId(m[1]); if (id) ids.add(id); }
    for (const m of t.detail.matchAll(/projects[\\/]([^\\/\s"']+)[\\/]/g)) ids.add(m[1]);
  }
  return ids;
}

/** how often a page following a claude an earlier server left running looks whether it is over (ms) */
const WATCH_MS = 2000;
/** how often a running home turn looks for a project its `npm run new` has just made (ms): the page lists it then, not when the
 *  whole turn ends (that can be many minutes later) */
const NEW_PROJECT_MS = 1000;

export class ChatRunner {
  private turns = new Map<string, Turn>();
  /** what each leftover claude was found to be (leftover.ts Verdicts; made on first use, after the constructor set o) */
  private verdictsOf?: Verdicts;
  private get verdicts() { return (this.verdictsOf ??= new Verdicts(this.o.liveness ?? LIVENESS)); }
  /** pages following a leftover claude: told when it is over (see attach) */
  private watchers = new Map<string, { listeners: Set<(e: ChatEvent) => void>; timer: ReturnType<typeof setInterval> }>();

  /** this server's address, for the Tellcut commands Claude runs (npm run new tells it to start analysing; tellcut propose…) */
  serverUrl?: string;
  /** promptFiles: the chat's own rules (apps/server/chat-prompt.md), then guides/quality.md and guides/workflow.md: put together
   *  for every turn (composePrompt), so an edit to any of them reaches the next message without a server restart */
  /** liveness, kill, watchMs: a test's stand-ins for how processes are looked at and ended, and how often a leftover one is */
  constructor(private o: { cmd: string; codex?: string; cwd: string; promptFiles: string[]; settingsFile?: string; projectsDir: string; liveness?: Liveness; kill?: (pid: number) => void; watchMs?: number }) {}

  /**
   * The claude an earlier server started in this thread and never saw end (leftover.ts): running while that very process lives
   * (sure), or while one whose start cannot be told could still be at work by the session log; null when there is no note (or a
   * turn of this server's runs). Over, its session log is final: what it says is recovered at once, without the quiet window.
   * While its start is still being asked (the first look, see ready) it counts as running, not sure: nothing resumes its session
   * or puts its reply back meanwhile.
   */
  private leftover(thread: string): { file: string; note: ClaudeNote; running: boolean; sure: boolean } | null {
    if (this.turns.has(thread)) return null;
    let file: string;
    try { file = chatFile(this.o.projectsDir, thread); } catch { return null; }
    const note = readNote(file);
    if (!note) return null;
    const v = this.verdicts.of(note);
    return { file, note, running: v === 'same' || v === 'pending' || (v === 'unknown' && recentlyActive(note)), sure: v === 'same' };
  }

  /** Waits until the claude an earlier server left in this thread is judged (its start asked without blocking the server): the
   *  routes call it first, so what they answer is never the "pending" guess. At once when there is no note. */
  async ready(thread: string): Promise<void> {
    if (this.turns.has(thread)) return;
    let file: string;
    try { file = chatFile(this.o.projectsDir, thread); } catch { return; }
    const note = readNote(file);
    if (note) await this.verdicts.ready(note);
  }

  /** a leftover claude's start is still being asked (see ready) */
  judging(thread: string): boolean {
    if (this.turns.has(thread)) return false;
    try { const note = readNote(chatFile(this.o.projectsDir, thread)); return !!note && this.verdicts.of(note) === 'pending'; } catch { return false; }
  }

  /** the thread with a reply that finished while no server was there put back (recover.ts), or null */
  recover(thread: string, t: ChatThread): ChatThread | null {
    const left = this.leftover(thread);
    return left?.running ? null : withRecovered(t, left ? { quietMs: 0 } : {});
  }

  /**
   * After a home reply that made new projects: the conversation goes on in the project's chat (same claude session) — the one
   * that was built (it has a cut.ts), else the one touched last; others made on the way (a first try in the wrong shape) are
   * named in the note. This home conversation keeps only the note. The project's id, or null.
   */
  private handOver(thread: string, home: ChatThread, before: Set<string>, tools: ChatTool[]): string | null {
    // only projects this turn made: another home chat (a second tab) may be making one at the same time. One that already has a
    // conversation is that tab's, even when this turn's tools named it (both tried the same id and this one fell back to `<id>-2`)
    const mine = touchedProjects(tools), dir = this.o.projectsDir;
    const made = [...projectIds(dir)].filter((id) => !before.has(id) && mine.has(id) && !existsSync(chatFile(dir, id)));
    if (!made.length) return null;
    const touched = (id: string) => { try { return statSync(join(dir, id, 'project.json')).mtimeMs; } catch { return 0; } };
    const built = made.filter((id) => existsSync(join(dir, id, 'cut.ts')));
    const id = (built.length ? built : made).sort((a, b) => touched(b) - touched(a))[0], target = chatFile(dir, id);
    const name = (pid: string) => { try { return JSON.parse(readFileSync(join(dir, pid, 'project.json'), 'utf8')).meta?.name || pid; } catch { return pid; } };
    const others = made.filter((x) => x !== id);
    writeThread(target, home);
    // the preset this conversation used last goes with it into the project
    const preset = home.messages.filter((m) => m.role === 'user' && m.preset).at(-1)?.preset;
    // (read and written under one hold of the project's lock: a tool the agent left running may still be writing the project)
    if (preset) try {
      updateProjectFile(join(dir, id), (p) => { p.meta = { ...p.meta, preset }; }, 'preset');
    } catch (e) { console.warn(`preset not written into ${id}: ${(e as Error).message}`); }
    writeThread(chatFile(dir, thread), { ...freshThread(), messages: [
      { role: 'assistant', text: `這串對話已移到專案「${name(id)}」（${id}）：上方的對話選單已切到它，可以在這裡繼續；要剪接細調，點左邊的專案進編輯器。${others.length ? `這次也建了沒用到的專案：${others.map((x) => `「${name(x)}」（${x}）`).join('、')}，不需要的話可以刪掉。` : ''}`, time: new Date().toISOString(), status: 'done',
        notice: { kind: 'moved', project: id, name: name(id), others: others.map((x) => ({ id: x, name: name(x) })) } }] });
    return id;
  }

  /** the thread of a running turn working on `project`: its own conversation, or one whose tools named it (a home draft making it) */
  busyWith(project: string): string | null {
    // the agent's commands may spell the folder another way (NTFS: the same folder); a thread id is the folder's own (ProjectStore.dir)
    const same = (x: string) => x.toLowerCase() === project.toLowerCase();
    for (const [thread, t] of this.turns) if (same(thread) || [...touchedProjects(t.tools)].some(same)) return thread;
    return this.elsewhere(project) ? project : null;
  }

  /** another server on the same projects/ is replying in this thread (its turn's lock is live), or a claude an earlier server
   *  left running still is */
  elsewhere(thread: string): boolean {
    if (this.turns.has(thread)) return false;
    try { if (lockHolder(turnLock(chatFile(this.o.projectsDir, thread)))) return true; } catch { return false; }
    return !!this.leftover(thread)?.running;
  }

  /** the running turn's words and steps so far; a leftover claude's are not known here (its reply is recovered when it is over) */
  running(thread: string): { text: string; tools: ChatTool[] } | null {
    const t = this.turns.get(thread);
    if (t) return { text: t.parser.partial, tools: [...t.tools] };
    return this.leftover(thread)?.running ? { text: '', tools: [] } : null;
  }

  /** Starts a turn; false when one is already running in this thread. */
  /** o.lang: the page's language, kept on the thread for the messages the server sends later; o.auto: a server-sent message;
   *  o.sources: the APIs ticked with this message, kept on the thread for this turn and the server's automatic ones after it */
  send(thread: string, text: string, context: string | null, on: (e: ChatEvent) => void, o: { engine?: ChatEngine; preset?: PresetChoice; lang?: Lang; auto?: ChatMessage['auto']; sources?: string[] } = {}): boolean {
    if (this.turns.has(thread)) return false;
    const file = chatFile(this.o.projectsDir, thread);
    mkdirSync(dirname(file), { recursive: true });
    // another server on the same projects/ is replying here: a second --resume of that session would mix the two up
    const release = tryLock(turnLock(file));
    if (!release) return false;
    // the claude an earlier server started here is still at work: a second one resuming its session would mix the two up, and
    // stopping it could lose what it is making (a render) — the message is refused (chat.busy) and the page follows that one
    let left: ReturnType<ChatRunner['leftover']>;
    try { left = this.leftover(thread); } catch (e) { release(); throw e; }
    if (left?.running) { release(); return false; }
    // a reply that finished while the server was down goes back in first (the conversation reads in order)
    let th: ChatThread;
    try {
      const read = readThread(file);
      // a first turn the server died in: claude made the session (its log is there) but "started" was never saved. Started again
      // with --session-id it failed ("already in use") on every message after; it is resumed instead, and its reply recovered
      if (read.engine !== 'codex' && !read.started && sessionLog(read.sessionId)) read.started = true;
      // a leftover claude known to be over wrote its last: no quiet window to wait out
      th = closeDangling(withRecovered(read, left ? { quietMs: 0 } : {}) ?? read);
      if (left) clearNote(file, left.note.pid);
    } catch (e) { release(); throw e; }
    const { preset, lang, auto, sources } = o;
    const engine = o.engine ?? th.engine ?? (auto || this.o.codex === undefined ? 'claude' : DEFAULT_CHAT_ENGINE);
    const gpt = engine === 'codex', codex = gpt ? codexProgram(this.o.codex ?? '') : null;
    const switched = engine !== (th.engine ?? 'claude');
    // A stopped Codex turn can have unreported usage. A new session prevents it leaking into the next turn.
    if (switched || (gpt && (!validTotals(th.codexTotals) || th.messages.at(-1)?.status !== 'done'))) {
      th.sessionId = randomUUID(); th.started = false;
      delete th.spent; delete th.spentIn; delete th.codexTotals; delete th.promptVersion;
    }
    const history = recentMessages(th);
    th.engine = engine;
    th.messages.push({ role: 'user', text, engine, time: new Date().toISOString(), ...(preset ? { preset } : {}), ...(auto ? { auto } : {}) });
    if (lang) th.lang = lang;
    if (sources) th.sources = sources;
    if (gpt ? !codex : !onPath(this.o.cmd)) {
      const failure = gpt ? { error: '找不到 Codex CLI，請安裝 @openai/codex 或切換到 Claude Code。' } : { error: NOT_FOUND, code: 'chat.notFound' as const };
      th.messages.push({ role: 'assistant', engine, text: '', time: new Date().toISOString(), status: 'error', ...failure });
      try { writeThread(file, th); } finally { release(); }
      on({ type: 'done', engine, status: 'error', text: '', ...failure });
      return true;
    }
    try { writeThread(file, th); } catch (e) { release(); throw e; }
    // the home chat that makes a project hands its conversation over to it (see handOver)
    const before = isHome(thread) ? projectIds(this.o.projectsDir) : null;
    const turn: Turn = { child: null as unknown as ChildProcess, parser: gpt ? new CodexParser() : new StreamParser(), tools: [], listeners: new Set([on]), stopped: false, release };
    this.turns.set(thread, turn);
    let closed = false, session = th.sessionId, resumed = false, saved = th.started, retried = false, promptVersion = '';
    // a project this home turn made (a folder with a project.json that its tools named, as in handOver) is told to the page at
    // once, so its list shows it while the agent goes on; looked for on a timer (the tool event comes before its command runs)
    // and at each tool event (the one after `new` finished)
    const told = new Set<string>();
    // only the ids the tools named are looked at (not a scan of every project folder each second): a plain folder name, not
    // _home or the like, holding a project.json
    const isProject = (id: string) => !id.startsWith('_') && !id.startsWith('.') && !/[\\/:]/.test(id) && existsSync(join(this.o.projectsDir, id, 'project.json'));
    const lookForNew = () => {
      if (!before || closed) return;
      for (const id of touchedProjects(turn.tools)) if (!before.has(id) && !told.has(id) && isProject(id)) {
        told.add(id);
        for (const l of turn.listeners) l({ type: 'project', id });
      }
    };
    const looking = before ? setInterval(lookForNew, NEW_PROJECT_MS) : undefined;
    looking?.unref?.();
    const emit = (e: ChatEvent) => {
      if (e.type === 'tool') turn.tools.push(e.tool);
      if (e.type === 'done') return end(e);
      for (const l of turn.listeners) l(e);
      if (e.type === 'tool') lookForNew();
    };
    // the session exists once claude has started it: saved at once, so a server that dies mid-turn leaves a thread that resumes it
    const markStarted = () => {
      if (turn.parser instanceof CodexParser && turn.parser.session) session = turn.parser.session;
      if (saved || !turn.parser.initialized) return;
      saved = true;
      try { const t2 = readThread(file); t2.sessionId = session; t2.started = true; writeThread(file, t2); } catch { /* end() writes it */ }
    };
    const end = (e: Extract<ChatEvent, { type: 'done' }>) => {
      if (closed) return;
      closed = true;
      clearInterval(looking);
      let done: Extract<ChatEvent, { type: 'done' }> = turn.stopped ? { type: 'done', status: 'stopped', text: turn.parser.partial, engine } : { ...e, engine };
      try {
        const t2 = readThread(file);
        if (turn.parser instanceof CodexParser && turn.parser.session) session = turn.parser.session;
        t2.sessionId = session;
        // only a session claude actually started can be resumed (a failure before that leaves the next one fresh)
        if (turn.parser.initialized) t2.started = true;
        if (turn.parser instanceof CodexParser) {
          t2.promptVersion = promptVersion;
          if (turn.parser.totals) {
            done.usage = codexUsage(turn.parser.totals, resumed && th.sessionId === session ? th.codexTotals : undefined);
            t2.codexTotals = turn.parser.totals;
          } else delete t2.codexTotals;
        } else {
          done = turnCost(t2, session, resumed, done);
          if (done.usage && (turn.parser.model || done.usage.cost !== undefined)) {
            done.usage = { ...done.usage, engine, ...(turn.parser.model && { model: turn.parser.model }),
              ...(done.usage.cost !== undefined && { costKind: 'reported' as const }) };
          }
        }
        t2.messages.push({ role: 'assistant', engine, text: done.text || turn.parser.partial, time: new Date().toISOString(), tools: turn.tools, status: done.status, ...(done.error ? { error: done.error } : {}),
          ...(done.code ? { code: done.code } : {}), ...(done.detail !== undefined ? { detail: done.detail } : {}), ...(done.usage ? { usage: done.usage } : {}) });
        writeThread(file, t2);
        const moved = before && done.status === 'done' ? this.handOver(thread, t2, before, turn.tools) : null;
        if (moved) done = { ...done, moved };
      } catch (err) {
        done = { type: 'done', status: 'error', text: done.text, error: `對話紀錄寫不進去：${(err as Error).message}`, code: 'chat.saveFailed', detail: (err as Error).message };
      } finally {
        if (turn.child?.pid) clearNote(file, turn.child.pid);
        this.turns.delete(thread);   // never left "running"
        turn.release();
      }
      for (const l of turn.listeners) l(done);
    };
    // a turn that cannot start (a prompt file gone, a rename an antivirus held) ends with the reason: thrown, it stayed "running"
    // for good, and from the retry below (inside the child's close) it took the whole server down
    const launch = (resume: boolean) => {
      try { start(resume); } catch (err) { end({ type: 'done', status: 'error', text: turn.parser.partial, error: `沒辦法開始回覆：${(err as Error).message}`, code: 'chat.startFailed', detail: (err as Error).message }); }
    };
    const start = (resume: boolean) => {
      resumed = resume;
      const env = chatEnv(process.env, this.serverUrl, th.sources ?? []);
      const promptFile = composePrompt(this.o.promptFiles, join(this.o.cwd, '.cache'));
      promptVersion = createHash('sha256').update(promptFile + CODEX_INSTRUCTIONS).digest('hex');
      const instructions = codex && (!resume || th.promptVersion !== promptVersion)
        ? readFileSync(promptFile, 'utf8') + '\n' + CODEX_INSTRUCTIONS : '';
      const args = claudeArgs({ session, resume, promptFile, settingsFile: this.o.settingsFile, configDir: env.CLAUDE_CONFIG_DIR || undefined });
      const child = codex
        ? spawn(codex.file, [...codex.args, ...codexArgs(resume ? session : undefined)], { cwd: this.o.cwd, env, windowsHide: true })
        : spawn(`${this.o.cmd} ${args.map(quote).join(' ')}`, { cwd: this.o.cwd, env, shell: true, windowsHide: true });
      turn.child = child;
      // which process this turn is, for a server started after this one stops mid-turn (leftover.ts)
      if (child.pid) writeNote(file, { pid: child.pid, at: Date.now(), session });
      let buf = '', stderr = '';
      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (d: string) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); for (const e of turn.parser.push(line)) emit(e); }
        markStarted();
      });
      child.stderr!.setEncoding('utf8');
      child.stderr!.on('data', (d: string) => { stderr = (stderr + d).slice(-16000); });
      child.on('error', (err) => { for (const e of turn.parser.finish(null, `${stderr}\n${err.message}`)) emit(e); });
      child.on('close', (code) => {
        if (buf.trim()) for (const e of turn.parser.push(buf)) emit(e);
        // a turn already ended (an 'error' event comes before 'close', and finish() then ended it) is never started again: its lock
        // is let go and it is no longer in this.turns, so a retry would be a claude nobody can stop, on a session the next turn resumes
        // claude no longer has this conversation (its files were cleaned up): start a new one with the same message
        const missing = turn.parser instanceof CodexParser && turn.parser.missingSession;
        if (!closed && resume && !turn.stopped && (missing || (!turn.parser.initialized && /no conversation found|no (?:session|rollout) found/i.test(stderr)))) {
          session = randomUUID(); saved = false;
          turn.parser = gpt ? new CodexParser() : new StreamParser();
          launch(false);
          return;
        }
        // claude already has this session (a first turn cut off before "started" was saved, its log out of sight): resume it, once
        if (!gpt && !closed && !resume && !retried && !turn.parser.initialized && !turn.stopped && /already in use/i.test(stderr)) {
          retried = true;
          turn.parser = new StreamParser();
          launch(true);
          return;
        }
        for (const e of turn.parser.finish(code, stderr)) emit(e);
        if (!closed) end({ type: 'done', status: turn.stopped ? 'stopped' : 'done', text: turn.parser.partial });
      });
      child.stdin!.on('error', () => {});
      child.stdin!.end([instructions, !resume && history, context, text].filter(Boolean).join('\n\n'));
    };
    launch(th.started);
    return true;
  }

  /** Follows the running turn (a page that came back); returns the unsubscribe, or null when nothing runs. */
  attach(thread: string, on: (e: ChatEvent) => void): (() => void) | null {
    const t = this.turns.get(thread);
    if (t) { t.listeners.add(on); return () => { t.listeners.delete(on); }; }
    // a claude an earlier server left running: its words cannot be streamed, but the page is told when it is over, with the
    // reply recovered from its log
    if (!this.leftover(thread)?.running) return null;
    let w = this.watchers.get(thread);
    if (!w) {
      w = { listeners: new Set(), timer: setInterval(() => this.settle(thread), this.o.watchMs ?? WATCH_MS) };
      w.timer.unref?.();
      this.watchers.set(thread, w);
    }
    const mine = w;
    mine.listeners.add(on);
    return () => { mine.listeners.delete(on); if (!mine.listeners.size && this.watchers.get(thread) === mine) { clearInterval(mine.timer); this.watchers.delete(thread); } };
  }

  /** A leftover claude the pages follow is over: its reply goes into the thread (the empty interrupted one when there is none) and
   *  they are told; a turn started here meanwhile is theirs to follow instead. */
  private settle(thread: string) {
    const w = this.watchers.get(thread), left = this.leftover(thread);
    if (!w || left?.running) return;
    clearInterval(w.timer);
    this.watchers.delete(thread);
    const now = this.turns.get(thread);
    if (now) { for (const l of w.listeners) now.listeners.add(l); return; }
    let done: Extract<ChatEvent, { type: 'done' }> = { type: 'done', status: 'done', text: '' };
    try {
      const file = chatFile(this.o.projectsDir, thread), release = tryLock(turnLock(file));
      // another server took the thread meanwhile: its to save (the page reads the thread again)
      if (release) try {
        const read = readThread(file), th = closeDangling(withRecovered(read, left ? { quietMs: 0 } : {}) ?? read);
        writeThread(file, th);
        if (left) clearNote(file, left.note.pid);
        const last = th.messages.at(-1);
        // the page words the recovered note itself once it reads the thread; the event carries no notice
        if (last?.role === 'assistant') done = { type: 'done', status: last.status ?? 'done', text: last.notice?.kind === 'recovered' ? last.text.replace(`\n\n${RECOVERED_NOTE}`, '') : last.text, ...(last.usage ? { usage: last.usage } : {}) };
      } finally { release(); }
    } catch { /* the page reads the thread again */ }
    for (const l of w.listeners) l(done);
  }

  stop(thread: string): boolean {
    const t = this.turns.get(thread);
    if (!t) {
      // a claude an earlier server left running is ended only when it is surely that process: a pid alone may be another's by now
      const left = this.leftover(thread);
      if (!left?.running || !left.sure) return false;
      (this.o.kill ?? ((pid: number) => killProcessTree(pid, 'SIGINT')))(left.note.pid);
      return true;
    }
    t.stopped = true;
    killTree(t.child);
    return true;
  }

  stopAll() {
    for (const id of [...this.turns.keys()]) this.stop(id);
    for (const w of this.watchers.values()) clearInterval(w.timer);
    this.watchers.clear();
  }
}

/** Ends the shell and its claude. Not once it has exited: Windows soon hands its pid to another process, and taskkill /T would
 *  end that one's whole tree (it took vitest workers with it). */
export function killTree(child: ChildProcess, run: typeof spawn = spawn) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  // the shell's child (claude) must go too: a signal to the shell alone leaves claude running (taskkill /T on Windows)
  killProcessTree(child.pid, 'SIGINT', run);
}
