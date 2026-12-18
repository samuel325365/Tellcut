import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, extname, join, resolve } from 'node:path';
import { abortError, ffmpeg, ffprobe, inFile, oneImage, parseLoudness, uprightSize } from '@tellcut/media-node';

export interface OutputSpec {
  width: number; height: number; fps: number; duration: number;
  /** Only for a single stationary video window in a dialogue layout. */
  motionFrame?: readonly number[];
}
export interface OutputQuality extends Partial<OutputSpec> {
  errors: string[];
  warnings: string[];
  frames?: number;
  audioDuration?: number;
  highBandDb?: number;
  lufs?: number;
  peak?: number;
  black?: number;
  freezes?: number;
  silences?: number;
  sheet?: string;
}

interface Stream {
  codec_type: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
}

/** One full decode. The first output counts frames, checks for gaps and measures the audio.
 * The second samples the same decoded frames rather than seeking in the source project. */
export async function verifyOutput(file: string, expected: OutputSpec, sheetFile: string, signal?: AbortSignal): Promise<OutputQuality> {
  const q: OutputQuality = { errors: [], warnings: [] };
  const { errors, warnings } = q;
  const source = resolve(file), sheet = resolve(sheetFile);
  const tmp = join(dirname(sheet), randomUUID() + extname(sheet));
  try {
    if (signal?.aborted) throw abortError();
    if (source === sheet || !/\.(jpe?g|png)$/i.test(sheet)) throw new Error('驗片縮圖需為獨立的 JPEG 或 PNG');
    const meta: { streams: Stream[] } = JSON.parse(await ffprobe(['-show_streams', '-of', 'json', source]));
    if (signal?.aborted) throw abortError();
    const video = meta.streams.find(s => s.codec_type === 'video'), audio = meta.streams.find(s => s.codec_type === 'audio');
    if (!video) errors.push('成品缺少影像軌');
    if (!audio) errors.push('成品缺少音軌');
    if (!video || !audio) return q;
    const { width, height } = uprightSize(video);
    const [num, den] = (video.avg_frame_rate ?? '').split('/').map(Number);
    const fps = num / den, duration = Number(video.duration), audioDuration = Number(audio.duration);
    if (![width, height, fps, duration, audioDuration].every(n => Number.isFinite(n) && n > 0)) throw new Error('無法讀取成品尺寸、幀率或影音長度');
    Object.assign(q, { width, height, fps, duration, audioDuration });
    if (width !== expected.width || height !== expected.height) errors.push('成品尺寸不符 ' + width + '×' + height);
    if (Math.abs(fps - expected.fps) > 0.001) errors.push('成品幀率不符 ' + fps);
    if (Math.abs(duration - expected.duration) > 1 / expected.fps + 0.001) errors.push('成品片長不符 ' + duration + ' 秒');
    if (Math.abs(audioDuration - duration) > Math.max(0.08, 1 / fps)) errors.push('成品影音長度不一致');

    const frames = Math.round(expected.fps * expected.duration);
    // Include the opening hook and closing call to action as well as chapter captions.
    const samples = [.018, .148, .278, .405, .524, .648, .783, .982].map(t => Math.floor(t * duration * fps));
    const select = samples.map(n => 'eq(n,' + n + ')').join('+');
    const size = width > height ? '320:180' : '216:384';
    // Large static margins dilute inter-frame differences. Keep black detection
    // and thumbnails full size and isolate the video only for the motion check.
    let motion = '';
    const f = expected.motionFrame;
    if (f?.length === 4 && f.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      const x = 2 * Math.ceil(f[0] * width / 2), y = 2 * Math.ceil(f[1] * height / 2);
      const w = 2 * Math.floor((f[0] + f[2]) * width / 2) - x;
      const h = 2 * Math.floor((f[1] + f[3]) * height / 2) - y;
      if (w > 0 && h > 0 && x + w <= width && y + h <= height) {
        motion = 'crop=' + [w,h,x,y].join(':') + ',';
        q.motionFrame = f;
      }
    }
    const filters = [
      '[0:v:0]split=2[scan][thumbs]',
      '[scan]blackdetect=d=0.18:pix_th=0.08,' + motion + 'freezedetect=n=-50dB:d=0.7[video]',
      '[0:a:0]asplit=2[full][band]',
      '[band]aresample=48000,highpass=f=3500,volumedetect[hi]',
      '[full]silencedetect=n=-50dB:d=0.42,ebur128=peak=true:framelog=verbose[audio]',
      "[thumbs]select='" + select + "',scale=" + size + ':force_original_aspect_ratio=decrease,pad=' + size + ':(ow-iw)/2:(oh-ih)/2,tile=4x2[sheet]',
    ];
    mkdirSync(dirname(tmp), { recursive: true });
    const { stdout, stderr } = await ffmpeg([
      '-nostats', '-progress', 'pipe:1', '-xerror', '-threads', '3', ...inFile(source),
      '-filter_complex', filters.join(';'), '-map', '[video]', '-map', '[audio]', '-map', '[hi]', '-fps_mode', 'passthrough', '-f', 'null', '-',
      '-map', '[sheet]', '-q:v', '3', ...oneImage(tmp),
    ], { signal, level: 'info', stdout: true });
    const count = stdout.toString().match(/^frame=\s*\d+/gm)?.at(-1);
    q.frames = count ? Number(count.split('=')[1]) : 0;
    if (q.frames !== frames) errors.push('解碼幀數不符 ' + q.frames + ' / ' + frames);
    const level = parseLoudness(stderr);
    if (!level || !Number.isFinite(level.lufs) || level.peak === undefined) errors.push('無法量測成品響度或真峰值');
    else {
      q.lufs = level.lufs;
      const high=Number(/mean_volume:\s*(-?[\d.]+) dB/.exec(stderr)?.[1]);
      if (Number.isFinite(high)) {
        q.highBandDb=high;
        if (high > -30 && high > level.lufs-7) warnings.push('高頻能量偏高，建議試聽');
      }
      if (!Number.isFinite(level.peak) || level.peak <= -50) errors.push('成品全片無聲或音量過低');
      else {
        q.peak = level.peak;
        if (level.peak > 0) warnings.push('真峰值超過 0 dBTP');
        if (level.lufs < -20 || level.lufs > -10) warnings.push('成品響度偏離目標 ' + level.lufs + ' LUFS');
      }
    }
    // Fades, photo holds and brief intentional pauses are common. Flag them for review
    // without rejecting an otherwise playable export. Limit detail even for a long film.
    const hits = (re: RegExp, label: string) => {
      const times = Array.from(stderr.matchAll(re), m => Number(m[1]).toFixed(2));
      if (times.length) warnings.push(label + ' ' + times.length + ' 段，起點 ' + times.slice(0, 4).join('、') + ' 秒');
      return times.length;
    };
    q.black = hits(/\bblack_start:\s*([\d.]+)/g, '黑畫面');
    q.freezes = hits(/\bfreeze_start:\s*([\d.]+)/g, '靜止畫面');
    q.silences = hits(/\bsilence_start:\s*([\d.]+)/g, '靜音');
    const blackSeconds = Array.from(stderr.matchAll(/\bblack_duration:\s*([\d.]+)/g), m => Number(m[1])).reduce((a, b) => a + b, 0);
    if (blackSeconds > 0 && blackSeconds >= duration - 1.5 / fps) errors.push('成品全片黑畫面');
    if (!statSync(tmp).size) throw new Error('無法產生驗片縮圖');
    renameSync(tmp, sheet);
    q.sheet = sheet;
  } catch (e) {
    if (signal?.aborted) throw abortError();
    errors.push('驗片失敗 ' + (e instanceof Error ? e.message : String(e)).trim().slice(-320));
  } finally {
    rmSync(tmp, { force: true });
  }
  return q;
}
