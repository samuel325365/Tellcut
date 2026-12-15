// Fresh and remade autoStory labels have two authored positions. Compare face overlap
// in those positions on the actual crop, so a portrait extraction from 16:9 is measured
// after reframing. One local MediaPipe process handles all sources, including stills.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cropAt, resolveTimes, visibleRegion, type Project, type SceneItem, type VideoItem } from '@tellcut/engine';
import { facesProvider, ffmpeg, inFile, oneImage, type FaceInfo } from '@tellcut/media-node';

type Sample = { label: SceneItem; clip: VideoItem; local: number; length: number };

function samples(p: Project) {
  const times = resolveTimes(p), frames: Sample[] = [];
  const clips = p.tracks.flatMap(t => t.kind === 'video' && !t.muted ? t.items : []);
  for (const track of p.tracks) if (track.kind === 'overlay' && !track.muted) for (const label of track.items) {
    if (label.type !== 'fx.autoStory' || typeof label.params.top !== 'boolean' || label.transform) continue;
    const span = times.get(label.id)!;
    for (const clip of clips) {
      const t = times.get(clip.id)!;
      const start = Math.max(t.start, span.start), end = Math.min(t.end, span.end);
      if (end - start < .12) continue;
      // Include each side of a cut even when the caption covers only a short tail.
      const n = p.sources[clip.source]?.kind === 'image' ? 1 : Math.min(3, Math.ceil((end - start) / 1.3));
      for (let i = 0; i < n; i++) frames.push({
        label, clip, length: t.end - t.start, local: start - t.start + (end - start) * (i + .5) / n,
      });
    }
  }
  return frames;
}

// Margins include the card, caption background or number tag in fresh-overlay.js.
// Preserve the planner's choice on ties or when no face is actually on screen.
export function labelRisk(look: unknown, top: boolean, boxes: FaceInfo['box'][]) {
  const y = (top ? 355 : 1330) / 1920;
  const upper = y - (look === 'diary' ? .087 : look === 'film' ? .058 : .08);
  const lower = y + .062;
  let risk = 0;
  for (const [x, y0, w, h] of boxes) {
    const width = Math.max(0, Math.min(.92, x + w) - Math.max(.06, x));
    const covered = Math.max(0, Math.min(lower, y0 + h) - Math.max(upper, y0));
    const eyes = y0 + .39 * h;
    risk += width * (covered + (eyes >= upper && eyes <= lower ? .12 : 0));
  }
  return risk;
}

export async function protectFaces(dir: string, project: Project, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted();
  const tasks = samples(project);
  if (!tasks.length) return 0;
  const tmp = mkdtempSync(join(tmpdir(), 'tc-layout-'));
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
      const raw = clip.freezeAt ?? (clip.in + local * clip.speed);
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
    let moved = 0;
    for (const [{ params }, boxes] of groups) {
      const top = !!params.top;
      if (labelRisk(params.look, top, boxes) > labelRisk(params.look, !top, boxes)) {
        params.top = !top;
        moved++;
      }
    }
    return moved;
  } catch {
    // Face detection is optional. Missing local weights or providers must not block a cut.
    signal?.throwIfAborted();
    return 0;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
