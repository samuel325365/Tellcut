import { createPortal } from 'preact/compat';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChatEngine } from '@tellcut/protocol';
import { autoApi, type AutoEvent, type AutoRequest } from './api.ts';
import { getLang } from './i18n/lang.ts';
import { t, type Key } from './i18n/index.ts';
import { useModal } from './modal.ts';

function Dialog({ close, children }: { close: () => void; children: ComponentChildren }) {
  const box = useRef<HTMLDivElement>(null);
  useModal(box, close);
  return createPortal(<div class="modal-back" onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
    <div role="dialog" aria-modal="true" aria-labelledby="auto-heading" ref={box} tabIndex={-1} class="save-block auto-edit">
      <h3 id="auto-heading">{t('auto.title')}</h3>
      {children}
    </div>
  </div>, document.body);
}

const phaseKeys: Record<string, Key> = {
  start: 'auto.preparing', ingest: 'auto.preparing', sheet: 'auto.preparing', reuse: 'auto.preparing',
  plan: 'auto.planning', repair: 'auto.repair', invalid: 'auto.repair', meter: 'auto.planning',
  check: 'auto.check', checked: 'auto.check', render: 'auto.render', verify: 'auto.verify',
  stopping: 'auto.stopping', done: 'auto.done', failed: 'auto.failed',
};
const errorKeys: Record<string, Key> = {
  budget: 'auto.budgetError', engine: 'auto.engineError', usage: 'auto.unknown', check: 'auto.checkError',
  render: 'auto.renderError', cancelled: 'auto.cancelled',
};
const final = (e?: AutoEvent) => e?.phase === 'done' || e?.phase === 'failed';

function Progress({ event: e }: { event: AutoEvent }) {
  const error = e.cancelled ? 'auto.cancelled' : errorKeys[e.code ?? ''] ?? 'auto.failed';
  return <section class="auto-result" role={e.phase === 'failed' ? 'alert' : 'status'} data-auto-phase={e.phase}>
    <strong>{t(e.phase === 'failed' ? error : phaseKeys[e.phase] ?? 'auto.preparing')}</strong>
    {e.phase === 'failed' && e.error && getLang() === 'zh' && !e.cancelled && <div>{e.error}</div>}
    {!!e.missing ? <div>{t('auto.unknown')}</div> : e.tokens !== undefined && e.calls !== 0 && <div>
      {e.tokens.toLocaleString('en-US')} tokens · {e.usd === undefined ? t('chat.unpriced') :
        t('chat.apiPrice', { usd: 'US$' + e.usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8 }) })}
    </div>}
    {!!e.warnings?.length && <details><summary>{t('auto.warnings', { n: e.warnings.length })}</summary>
      {e.warnings.map(w => <div>{w}</div>)}</details>}
    {e.phase === 'done' && e.project && <a href={'?id=' + encodeURIComponent(e.project)} target="_blank" rel="noopener" data-auto-open-result>
      {t('auto.open')} ↗</a>}
  </section>;
}

type State = 'loading' | 'disabled' | 'offline' | 'ready' | 'running';

/** The first click reads status. Only an explicit Start creates a new project. A lost stream is
 * reattached by GET, never by repeating the request that may already have started a paid call. */
export function AutoEdit({ source, engine, busy }: { source: string; engine: ChatEngine; busy: boolean }) {
  const [open, setOpen] = useState(false), [state, setState] = useState<State>('loading');
  const [event, setEvent] = useState<AutoEvent>(), [stopError, setStopError] = useState(false);
  const [mode, setMode] = useState<AutoRequest['mode']>('fresh');
  const [choice, setChoice] = useState(engine);
  const channel = useRef<AbortController | null>(null), form = useRef<HTMLFormElement>(null);
  useEffect(() => () => channel.current?.abort(), []);
  const running = state === 'running';
  const connect = async (request?: AutoRequest) => {
    if (channel.current) return;
    const c = new AbortController();
    channel.current = c;
    setEvent(undefined); setStopError(false); setState(request ? 'running' : 'loading');
    let latest: AutoEvent | undefined;
    const accept = (e: AutoEvent) => {
      if (c.signal.aborted) return;
      latest = { ...e, tokens: e.tokens ?? latest?.tokens, usd: e.usd ?? latest?.usd, missing: e.missing ?? latest?.missing };
      setEvent(latest);
    };
    try {
      if (request) await autoApi.start(source, request, accept, c.signal);
      else {
        const info = await autoApi.status(source, c.signal);
        if (c.signal.aborted) return;
        if (info.event) accept(info.event);
        if (!info.running) { setState(info.enabled ? 'ready' : 'disabled'); return; }
        setState('running');
        await autoApi.watch(source, accept, c.signal);
      }
      if (!c.signal.aborted) setState(final(latest) ? 'ready' : 'offline');
    } catch {
      if (!c.signal.aborted) setState('offline');
    } finally { channel.current = null; }
  };
  const start = () => {
    const el = form.current;
    if (!el || state !== 'ready' || busy || !el.reportValidity()) return;
    const input = new FormData(el), brief = String(input.get('brief') ?? '').trim();
    if (mode === 'fix' && !brief) { el.querySelector('textarea')?.focus(); return; }
    void connect({ engine: input.get('engine') as ChatEngine, mode, brief, style: (input.get('style') ?? 'diary') as AutoRequest['style'],
      duration: Number(input.get('duration') ?? 96), budgetUsd: Number(input.get('budgetUsd')),
      tokenBudget: Number(input.get('tokenBudget')), retries: Number(input.get('retries')) });
  };
  const close = () => setOpen(false);
  return <>
    <button type="button" class="api-btn auto-trigger" data-auto-open aria-haspopup="dialog" aria-label={t('auto.title')}
      data-tip={t('auto.title')} onClick={() => { setOpen(true); setChoice(engine); void connect(); }}>
      {running ? '● ' : event?.phase === 'done' ? '✓ ' : event?.phase === 'failed' ? '! ' : ''}{t('auto.short')}
    </button>
    {open && <Dialog close={close}>
      {event && <Progress event={event} />}
      {state === 'disabled' && <p role="alert">{t('auto.disabled')}</p>}
      {state === 'loading' && <p role="status">{t('auto.loading')}</p>}
      {state === 'offline' && <p role="alert">{t('auto.disconnected')}</p>}
      {running && <p>{t('auto.background')}</p>}
      {stopError && running && <p role="alert">{t('auto.stopError')}</p>}
      {state === 'ready' && <form ref={form} class="save-block-form" onSubmit={e => e.preventDefault()}>
        <p>{t('auto.intro')}</p>
        <div class="auto-row">
          <label>{t('auto.mode')}<select name="mode" value={mode} onChange={e => setMode(e.currentTarget.value as AutoRequest['mode'])}>
            {(['fresh', 'remake', 'fix'] as const).map(m => <option value={m}>{t(`auto.${m}`)}</option>)}
          </select></label>
          <label>{t('chat.engine')}<select name="engine" value={choice} onChange={e => setChoice(e.currentTarget.value as ChatEngine)}>
            <option value="codex">Codex · {mode === 'fix' ? 'GPT-6.1 Terra' : 'GPT-6.3 Astra'}</option>
            <option value="claude">Claude Code · {mode === 'fix' ? 'Haiku 5.5' : 'Sonnet 5.5'}</option>
          </select></label>
        </div>
        {mode === 'fresh' && <div class="auto-row">
          <label>{t('auto.style')}<select name="style">
            {(['diary', 'editorial', 'film'] as const).map(s => <option value={s}>{t(`auto.${s}`)}</option>)}
          </select></label>
          <label>{t('auto.duration')}<input type="number" name="duration" min={3} max={3600} defaultValue="96" required /></label>
        </div>}
        <label>{t(mode === 'fix' ? 'auto.fixBrief' : 'auto.brief')}
          <textarea rows={3} name="brief" required={mode === 'fix'} maxLength={3400} />
        </label>
        <div class="auto-row">
          <label>{t('auto.budget')}<input type="number" name="budgetUsd" min={0.000001} step="any" defaultValue="1.50" required /></label>
          <label>{t('auto.tokens')}<input type="number" name="tokenBudget" min={1} defaultValue="100000" required /></label>
          <label>{t('auto.retries')}<input type="number" name="retries" min={0} max={3} defaultValue="1" required /></label>
        </div>
        <p>{t('auto.limits')}</p>
      </form>}
      <footer>
        <button type="button" data-auto-close onClick={close}>{t('lib.close')}</button>
        {running && <button type="button" disabled={!event?.project || event.phase === 'stopping'} data-auto-stop
          onClick={() => { if (event?.project) void autoApi.stop(source, event.project).catch(() => setStopError(true)); }}>{t('chat.stop')}</button>}
        {state === 'offline' && <button type="button" data-auto-reconnect onClick={() => void connect()}>{t('auto.reconnect')}</button>}
        {state === 'ready' && <button type="button" class="primary" data-auto-start disabled={busy} onClick={start}>{t('auto.start')}</button>}
      </footer>
    </Dialog>}
  </>;
}
