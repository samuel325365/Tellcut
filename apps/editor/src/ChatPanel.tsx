// A chat thread on screen (spec 2026-10-16-in-editor-chat §2.3), the same on the home page and in the editor's 對話 tab:
// a welcome when empty, messages in a reading column, steps folded into one line, a composer with attached material.
// Labels follow the surface (English in the editor); explanations and status notes follow the chosen language on both.
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useReducer, useRef, useState } from 'preact/hooks';
import { DEFAULT_CHAT_ENGINE, pickText, type ChatEngine, type Lang, type PresetInfo } from '@tellcut/protocol';
import type { ChatMessage, ChatSession, ChatTool, Usage } from './chat.ts';
import { renderMarkdown } from './markdown.tsx';
import { withAttachments, type Attachment } from './attachments.ts';
import { errText, listJoin, t, tn, uiLabel } from './i18n/index.ts';
import { composing } from './keys.ts';
import { getLang, useLang } from './i18n/lang.ts';
import { analysisText, chatErrorText, noticeText, toolText } from './i18n/format.ts';
import { IconArrowUp, IconPlug, IconPlus, IconSpark, IconStop, IconX, kindIcon } from './icons.tsx';
import { SourcePicker, sourceName } from './SourcePicker.tsx';
import { AutoEdit } from './AutoEdit.tsx';
import type { SourceInfo } from '@tellcut/protocol';

function Steps({ tools }: { tools: ChatTool[] }) {
  const [open, setOpen] = useState(false), [detail, setDetail] = useState<number | null>(null);
  const denied = tools.filter((x) => x.kind === 'denied').length;
  return (
    <div class="steps">
      <button class="steps-fold" data-steps onClick={() => setOpen(!open)}>
        <span class={`caret${open ? ' open' : ''}`}>▸</span>{tn('chat.steps', tools.length)}{denied ? t('chat.denied', { n: denied }) : ''}
      </button>
      {open && <div class="tools">{tools.map((x, i) => (
        <div class={`tool k-${x.kind}`} data-tip={x.detail} onClick={() => setDetail(detail === i ? null : i)}>
          {toolText(x)}{detail === i && x.detail && <pre>{x.detail}</pre>}
        </div>
      ))}</div>}
    </div>
  );
}

const num = (n: number) => n.toLocaleString('en-US');
/** tokens in the language's own unit: 萬 / 万 (10,000) for zh and ja, k (1,000) for en */
export const tokensText = (n: number, lang: Lang = getLang()) => n < 10000 ? t('chat.tokens', { n: num(n) }, lang)
  : t('chat.tokensBig', { n: (n / (lang === 'en' ? 1000 : 10000)).toFixed(1) }, lang);
const ENGINE_LABELS: Record<ChatEngine, string> = { codex: 'GPT-6.3 Astra', claude: 'Claude Code' };
/** Preserve small prices on short turns. Both engines show API-equivalent estimates in US dollars. */
export function costText(usd: number) {
  const digits = usd >= 0.01 || usd === 0 ? 2 : usd >= 0.001 ? 3 : 6;
  return t('chat.apiPrice', { usd: usd > 0 && usd < 0.000001 ? '< US$0.000001' : 'US$' + usd.toFixed(digits) });
}

const total = (u: Usage) => u.input + u.cacheWrite + u.cacheRead + u.output;
const hasCost = (u: Usage) => u.cost !== undefined && Number.isFinite(u.cost) && u.cost >= 0;
function summary(us: Usage[]) {
  const priced = us.filter(hasCost);
  const usd = priced.reduce((n, u) => n + u.cost!, 0);
  return [tokensText(us.reduce((n, u) => n + total(u), 0)), priced.length ? costText(usd) : t('chat.unpriced')].join(' · ')
    + (priced.length && priced.length < us.length ? tn('chat.noPrice', us.length - priced.length) : '');
}
function breakdown(us: Usage[]) {
  const sum = (key: 'input' | 'cacheRead' | 'cacheWrite' | 'output' | 'reasoning') => us.reduce((n, u) => n + (u[key] ?? 0), 0);
  const tokens = t('chat.exactTokens', { n: num(us.reduce((n, u) => n + total(u), 0)) });
  const counts = t('chat.usageTip', { input: num(sum('input')), cacheWrite: num(sum('cacheWrite')), cacheRead: num(sum('cacheRead')), output: num(sum('output')) });
  // The reasoning token count describes a subset of output, so it never increases the total.
  return [tokens, counts, sum('reasoning') ? t('chat.reasoning', { n: num(sum('reasoning')) }) : ''].filter(Boolean).join('\n');
}

function UsageLine({ message }: { message: ChatMessage }) {
  const u = message.usage!;
  // Unlabelled records predate the engine selector and came from Claude Code.
  const engine = u.engine ?? message.engine ?? 'claude';
  const details = [u.model, breakdown([u]), hasCost(u) ? t('chat.priceNote') : ''].filter(Boolean).join('\n');
  return <details class="usage">
    <summary data-usage data-tip={details}>{ENGINE_LABELS[engine]} · {summary([u])}</summary>
    <div class="usage-details">{details}</div>
  </details>;
}

function ThreadTotal({ messages }: { messages: ChatMessage[] }) {
  const replies = messages.filter(m => m.role === 'assistant' && m.notice?.kind !== 'moved');
  const us = replies.flatMap(m => m.usage ? [m.usage] : []);
  if (replies.length < 2 || !us.length) return null;
  const engines = (['codex', 'claude'] as const).map(engine => {
    const group = replies.flatMap(m => m.usage && (m.usage.engine ?? m.engine ?? 'claude') === engine ? [m.usage] : []);
    return group.length ? ENGINE_LABELS[engine] + ' · ' + summary(group) : '';
  }).filter(Boolean);
  const details = [breakdown(us), ...engines, us.some(hasCost) ? t('chat.priceNote') : ''].filter(Boolean).join('\n');
  return <details class="usage thread-total">
    <summary data-thread-total data-tip={details}>
      {t('chat.threadTotal', { tokens: summary(us) })}
      {replies.length > us.length && tn('chat.noUsage', replies.length - us.length)}
    </summary>
    <div class="usage-details">{details}</div>
  </details>;
}

function Message({ m, presetNames }: { m: ChatMessage; presetNames?: Record<string, string> }) {
  if (m.role === 'user') return (
    <div class="msg user">
      {m.preset && <span class="msg-preset" data-msg-preset>{presetNames?.[m.preset.id] ?? m.preset.id}</span>}
      {m.auto === 'analysis' ? t('chat.autoAnalysis') : m.auto === 'analysis-partial' ? t('chat.autoAnalysisPartial') : m.text}
    </div>
  );
  return (
    <div class="msg assistant">
      <span class="mark" aria-hidden="true"><IconSpark size={14} /></span>
      <div class="body">
        {m.tools?.length ? <Steps tools={m.tools} /> : null}
        {m.text && renderMarkdown(noticeText(m))}
        {m.status === 'stopped' && <div class="note">{t('chat.stopped')}</div>}
        {m.status === 'interrupted' && <div class="note">{t('chat.interrupted')}</div>}
        {m.status === 'error' && m.error && <div class="note err">{chatErrorText(m)}</div>}
        {m.usage && <UsageLine message={m} />}
      </div>
    </div>
  );
}

export interface ChatPanelProps {
  session: ChatSession;
  projectId?: string;
  /** where the panel sits: labels are English in the editor, the chosen language on the home page (default) */
  surface?: 'home' | 'editor';
  hint?: string;
  /** the home page's empty state: a title over the composer and suggestions that fill it */
  welcome?: { title: string; suggestions?: string[]; below?: ComponentChildren };
  attachments?: Attachment[];
  onAttach?: () => void;
  onDetach?: (i: number) => void;
  /** after a message went out (the home page clears its attachments) */
  onSent?: () => void;
  /** the preset picked on the home page, with the styles ticked and the options set in its dialog: a tag in the composer, sent with the message */
  preset?: { info: PresetInfo; styles: string[]; fields?: Record<string, string> } | null;
  onClearPreset?: () => void;
  /** preset id → the name to show on past messages that used it */
  presetNames?: Record<string, string>;
  /** words to put after what is in the box (a preset's style examples); a new `n` puts them in once */
  append?: { text: string; n: number };
}

export function ChatPanel({ session, projectId, surface = 'home', hint, welcome, attachments = [], onAttach, onDetach, onSent, preset, onClearPreset, presetNames, append }: ChatPanelProps) {
  const lang = useLang();
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  useEffect(() => session.subscribe(redraw as () => void), [session]);
  const s = session.state, [text, setText] = useState('');
  const list = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), atBottom = useRef(true), lastTop = useRef(0);
  // follow new text only while the reader is at the bottom
  useEffect(() => { const el = list.current; if (el && atBottom.current) { el.scrollTop = el.scrollHeight; lastTop.current = el.scrollTop; } });
  // the box grows with what is typed (up to a limit); a box not on screen (the editor's chat tab before it is opened) measures 0:
  // left to its CSS height then, not pinned at 0. Growing it makes the list shorter: a list at its bottom stays there (else the
  // reply to what is being typed was followed no more, seen 2026-11-04)
  useEffect(() => {
    const el = box.current, pinned = atBottom.current;
    if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight ? `${Math.min(240, el.scrollHeight)}px` : ''; }
    const l = list.current;
    if (l && pinned) { l.scrollTop = l.scrollHeight; lastTop.current = l.scrollTop; atBottom.current = true; }
  }, [text]);
  // the API menu: the source list is asked for when the panel first shows, and again each time the menu opens (a key put in
  // sources.local.json meanwhile counts without reloading the page); the last list shows while the new one comes
  const [picking, setPicking] = useState(false), [rows, setRows] = useState<SourceInfo[] | null>(null), [rowsError, setRowsError] = useState(''), [reload, setReload] = useState(0);
  useEffect(() => {
    if (!session.picksSources || (rows && !picking)) return;
    let gone = false;
    session.listSources().then((r) => { if (!gone) { setRows(r.sources); setRowsError(''); } }, (e: Error) => { if (!gone) setRowsError(errText(e)); });
    return () => { gone = true; };
  }, [session, picking, reload]);
  const picked = s.sources ?? [], pickedNames = picked.map((id) => sourceName(id, rows?.find((r) => r.id === id)?.label, surface));
  const closePicker = useCallback(() => setPicking(false), []);
  // a message the server refused comes back into the box (a typed-over box keeps what is in it)
  useEffect(() => { if (s.unsent !== undefined) { const x = session.takeUnsent?.(); if (x) setText((now) => now || x); } }, [s.unsent]);
  // only a new `n` puts words in: a panel made afresh (another thread, or back home) must not take the last ones again
  const appended = useRef(append?.n);
  useEffect(() => {
    if (!append?.text || append.n === appended.current) return;
    appended.current = append.n;
    setText((now) => (now ? `${now}\n${append.text}` : append.text));
    box.current?.focus();
  }, [append?.n]);
  const canSend = !s.running && (!!text.trim() || attachments.length > 0 || !!preset);
  const fieldCount = Object.keys(preset?.fields ?? {}).length;
  const send = () => {
    if (!canSend) return;
    void session.send(withAttachments(text, attachments, surface),preset ? { id: preset.info.id, styles: preset.styles, ...(fieldCount ? { fields: preset.fields } : {}) } : undefined);
    setText('');
    // whoever sends wants to see the answer: follow it from the bottom
    atBottom.current = true;
    onSent?.();
  };
  const empty = !s.messages.length && !s.partial, attachKey = surface === 'editor' ? 'chat.attachEditor' : 'chat.attach';
  const composer = (
    <div class={`composer${empty && welcome ? ' big' : ''}`}>
      {(attachments.length > 0 || preset) && <div class="chips">{preset && <span class="chip preset-tag" data-preset-tag>
        <i class="dot" />{pickText(preset.info.name, lang)}{preset.styles.length > 0 && <small>{tn('chat.styleCount', preset.styles.length, {}, surface === 'editor' ? 'en' : undefined)}</small>}
        {fieldCount > 0 && <small>{tn('chat.fieldCount', fieldCount, {}, surface === 'editor' ? 'en' : undefined)}</small>}
        {onClearPreset && <button class="chip-x" data-tip={t('chat.removePreset')} aria-label={t('chat.removePreset')} onClick={onClearPreset}><IconX size={12} /></button>}</span>}{attachments.map((a, i) => {
        const Icon = kindIcon(a.kind);
        return <span class="chip" data-chip data-tip={a.path}><Icon size={14} />{a.name}{a.kind === 'dir' && <small>{uiLabel('chat.folder', surface)}</small>}
          {onDetach && <button class="chip-x" data-tip={t('chat.remove')} aria-label={t('chat.remove')} onClick={() => onDetach(i)}><IconX size={12} /></button>}</span>;
      })}</div>}
      <textarea data-chat-input ref={box} rows={1} value={text} placeholder={t(empty && welcome ? 'chat.phWelcome' : 'chat.phReply')} data-tip={t('chat.inputTip')}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !composing(e)) { e.preventDefault(); send(); } }} />
      <div class="composer-bar">
        {onAttach && <button class="icon-btn" data-attach data-tip={t(attachKey)} aria-label={t(attachKey)} onClick={onAttach}><IconPlus /></button>}
        {/* the count on the button and the names in its tip: no tag above the words (a new row made the home page's centred welcome jump) */}
        {session.picksSources && <button class="api-btn" data-api aria-expanded={picking} data-tip={picked.length ? `${t('api.tagTip')}\n${listJoin(pickedNames)}` : t('api.buttonTip')}
          aria-label={t('api.buttonTip')} onClick={() => setPicking(!picking)}>
          <IconPlug size={16} />{uiLabel('api.button', surface)}{picked.length > 0 && <span class="n">{picked.length}</span>}</button>}
        <span class="grow" />
        {surface === 'editor' && projectId && <AutoEdit key={projectId} source={projectId} engine={s.engine ?? DEFAULT_CHAT_ENGINE} busy={s.running} />}
        <select class="engine-picker" data-chat-engine aria-label={t('chat.engine')} data-tip={t('chat.engineTip')}
          disabled={s.running} value={s.engine ?? DEFAULT_CHAT_ENGINE}
          onChange={(e) => session.setEngine(e.currentTarget.value as ChatEngine)}>
          <option value="codex">{ENGINE_LABELS.codex}</option>
          <option value="claude">{ENGINE_LABELS.claude}</option>
        </select>
        {s.running
          ? <button class="round stop" data-chat-stop data-tip={t('chat.stop')} aria-label={t('chat.stop')} onClick={() => void session.stop()}><IconStop /></button>
          : <button class="round send" data-chat-send data-tip={t('chat.send')} aria-label={t('chat.send')} disabled={!canSend} onClick={send}><IconArrowUp /></button>}
      </div>
      {picking && <SourcePicker rows={rows} error={rowsError} picked={picked} surface={surface} onClose={closePicker}
        onToggle={(id) => { const now = session.state.sources ?? []; void session.setSources(now.includes(id) ? now.filter((x) => x !== id) : [...now, id]); }}
        onClear={() => void session.setSources([])}
        onSaveKey={session.takesKeys ? (id, key) => session.saveSourceKey(id, key) : undefined}
        // a key just kept: the list again (it can be ticked now) and ticked, since that is what the click was for
        onKeySaved={(id) => { setReload((n) => n + 1); const now = session.state.sources ?? []; if (!now.includes(id)) void session.setSources([...now, id]); }} />}
    </div>
  );
  if (empty && welcome) return (
    <div class="chat welcome-mode" data-chat>
      <div class="welcome">
        <h2><span class="mark"><IconSpark size={22} /></span>{welcome.title}</h2>
        {composer}
        {welcome.suggestions && <div class="suggest">{welcome.suggestions.map((x) => <button data-suggest onClick={() => { setText(x); box.current?.focus(); }}>{x}</button>)}</div>}
        {welcome.below}
        {s.error && <div class="chat-error">{s.error}</div>}
      </div>
    </div>
  );
  const last = s.partial?.tools.at(-1);
  return (
    <div class="chat" data-chat>
      <div class="msgs" ref={list} onScroll={(e) => {
        // only a scroll up lets go of the bottom: a reply that grew before this event arrived (or a box grown with the words) is
        // not the reader leaving (the list stopped following replies, seen 2026-11-04)
        const el = e.currentTarget as HTMLDivElement;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 24) atBottom.current = true;
        else if (el.scrollTop < lastTop.current - 1) atBottom.current = false;
        lastTop.current = el.scrollTop;
      }}>
        <div class="column">
          {empty && hint && <p class="hint">{hint}</p>}
          {s.messages.map((m) => <Message m={m} presetNames={presetNames} />)}
          {!s.partial && <ThreadTotal messages={s.messages} />}
          {s.analyzing && !s.running && <div class="note analyzing" data-analyzing><span class="dots"><i /><i /><i /></span>{t('chat.analysing', { what: s.analysis ? analysisText(s.analysis) : s.analyzing })}</div>}
          {s.partial && <div class="msg assistant running">
            <span class="mark" aria-hidden="true"><IconSpark size={14} /></span>
            <div class="body">
              {s.partial.text ? renderMarkdown(s.partial.text) : null}
              <div class="working"><span class="dots"><i /><i /><i /></span>{last ? toolText(last) : t('chat.working')}</div>
            </div>
          </div>}
        </div>
      </div>
      {s.error && !s.running && <div class="chat-error">{s.error}</div>}
      <div class="dock">{composer}</div>
    </div>
  );
}
