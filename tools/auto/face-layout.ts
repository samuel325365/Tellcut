// Fresh and remade autoStory labels have two authored positions. Compare face overlap
// in those positions on the actual crop, so a portrait extraction from 16:9 is measured
// after reframing. One local MediaPipe process handles all sources, including stills.
import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cropAt, resolveTimes, visibleRegion, type Project, type SceneItem, type VideoItem } from '@tellcut/engine';
import { makeScratchDir, facesProvider, ffmpeg, inFile, oneImage, type FaceInfo } from '@tellcut/media-node';

type Sample = { label: SceneItem; clip: VideoItem; local: number; length: number };

function samples(p: Project) {
  const times = resolveTimes(p), frames: Sample[] = [];
  const clips = p.tracks.flatMap(t => t.kind === 'video' && t.id !== 'bgv' && !t.muted ? t.items : []);
  for (const track of p.tracks) if (track.kind === 'overlay' && !track.muted) for (const label of track.items) {
    if ((label.type !== 'fx.autoStory' && !label.type.startsWith('fx.b2')) || label.params.look==='dialogue' || typeof label.params.top !== 'boolean' || label.transform) continue;
    const span = times.get(label.id)!;
    for (const clip of clips) {
      const t = times.get(clip.id)!;
      const start = Math.max(t.start, span.start), end = Math.min(t.end, span.end);
      if (end - start < .12) continue;
      // Include each side of a cut even when the caption covers only a short tail.
      const n = p.sources[clip.source]?.kind === 'image' ? 1 : Math.min(12, Math.max(2,Math.ceil((end - start) / .48)));
      for (let i = 0; i < n; i++) frames.push({
        label, clip, length: t.end - t.start, local: start - t.start + (end - start) * (i + .5) / n,
      });
    }
  }
  return frames;
}

// Margins include the card, caption background or number tag in fresh-overlay.js.
// Preserve the planner's choice on ties or when no face is actually on screen.
export function labelRisk(look: unknown, top: boolean, boxes: FaceInfo['box'][], anchor = 0, badge=false) {
  const y = (anchor || (top ? 355 : 1330)) / 1920;
  const upper = y - (look === 'diary' ? .087 : look === 'film' ? .058 : .08);
  const lower = y + (badge ? .098 : .062);
  let risk = 0;
  for (const [x, y0, w, h] of boxes) {
    // Face detectors often stop at the eyebrows. Protect the forehead, chin,
    // and a small margin for movement between sampled frames.
    const width = Math.max(0, Math.min(.95, x + w + .025) - Math.max(.035, x - .025));
    const covered = Math.max(0, Math.min(lower, y0+h+Math.min(.04,h*.12)) - Math.max(upper, y0-Math.min(.085,h*.28)));
    const eyes = y0 + .39 * h;
    risk += width * (covered + (eyes >= upper && eyes <= lower ? .12 : 0));
  }
  return risk;
}

// Search extra heights only in new templates that expose the anchor parameter.
// Keep the original placement if it already clears the face.
export function safeAnchor(look:unknown,top:boolean,boxes:FaceInfo['box'][],badge=false) {
  const bottom=badge?1390:1510;
  const choices = top ? [0,252,bottom,565,1110,850] : [0,bottom,252,1110,565,850];
  for(let y=280;y<=bottom;y+=48)choices.push(y);
  return choices.reduce((a,b)=>labelRisk(look,top,boxes,b,badge)<labelRisk(look,top,boxes,a,badge)?b:a);
}

export type FaceAudit = { requested:number; scanned:number; conflicts:number[]; before?:number[] };
export async function protectFaces(dir: string, project: Project, signal?: AbortSignal, audit?:FaceAudit): Promise<number> {
  signal?.throwIfAborted();
  const tasks = samples(project);
  if (audit) audit.requested=tasks.length;
  if (!tasks.length) return 0;
  const tmp = makeScratchDir('tc-layout-');
  try {
    const detector = facesProvider();
    if (detector.online || !(await detector.check()).ok) return 0;
    const images: string[] = [], done: Sample[] = [];
    for (const sample of tasks) {
      signal?.throwIfAborted();
      const { clip, local, length } = sample;
      const s = project.sources[clip.source];
      if (!s) continue;
      const region = visibleRegion(s.width, s.height, project.meta.width * clip.frame[2],
        project.meta.height * clip.frame[3], cropAt(clip.crop, local, length));
      const raw = clip.in + Math.min(clip.freezeAt??Infinity,local)*clip.speed;
      const seek = s.kind === 'image' ? [] : ['-ss', Math.max(0, raw).toFixed(4)];
      const file = join(tmp, images.length + '.jpg');
      const vf = 'crop=iw*' + region.w + ':ih*' + region.h + ':iw*' + region.x0 + ':ih*' + region.y0 +
        ',scale=448:448:force_original_aspect_ratio=decrease';
      try {
        await ffmpeg([...seek, '-threads', '2', ...inFile(resolve(dir, s.path)), '-an', '-vf', vf, ...oneImage(file)], { signal });
      } catch { signal?.throwIfAborted(); continue; }
      if (existsSync(file)) { images.push(file); done.push(sample); }
    }
    signal?.throwIfAborted();
    if (!images.length) return 0;
    const found = await detector.detect(images, { signal });
    signal?.throwIfAborted();
    const groups = new Map<SceneItem, FaceInfo['box'][]>();
    for (const [i, { clip, label }] of done.entries()) {
      const boxes = groups.get(label) ?? [], [x, y, w, h] = clip.frame;
      for (const { box: b } of found[i] ?? []) boxes.push([x + w * b[0], y + h * b[1], w * b[2], h * b[3]]);
      groups.set(label, boxes);
    }
    if (audit) audit.scanned=Math.min(done.length,found.length);
    const times=resolveTimes(project);
    let moved = 0;
    for (const [label, boxes] of groups) {
      const {params}=label;
      const top = !!params.top;
      const badge=!!params.resume;
      if(audit?.before&&labelRisk(params.look,top,boxes,Number(params.anchor)||0,badge)>.0001)
        audit.before.push(+times.get(label.id)!.start.toFixed(2));
      if(typeof params.anchor==='number'&&params.anchor>0&&labelRisk(params.look,top,boxes,params.anchor,badge)===0)continue;
      const flip=labelRisk(params.look,top,boxes,0,badge)>labelRisk(params.look,!top,boxes,0,badge);
      const next=flip?!top:top;
      const flexible=typeof params.anchor==='number';
      const anchor=flexible?safeAnchor(params.look,next,boxes,badge):0;
      if(flip || (flexible && params.anchor!==anchor)) {
        params.top=next;
        if(flexible) params.anchor=anchor;
        moved++;
      }
      if (audit && labelRisk(params.look,next,boxes,anchor,badge)>.0001) {
        audit.conflicts.push(+times.get(label.id)!.start.toFixed(2));
      }
    }
    return moved;
  } catch {
    // Face detection is optional. Missing local weights or providers must not block a cut.
    signal?.throwIfAborted();
    return 0;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
