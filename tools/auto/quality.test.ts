import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpeg } from '@tellcut/media-node';
import { verifyOutput } from './quality.ts';

const spec = { width: 90, height: 160, fps: 15, duration: 2 };
const tone = 'sine=f=440:r=48000:d=2,volume=1.8';
const motion = 'testsrc2=s=90x160:r=15:d=2';
async function fixture(video = motion, audio: string | null = tone) {
  const dir = mkdtempSync(join(tmpdir(), 'QA 100%done-'));
  const file = join(dir, '測試.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', video, ...(audio ? ['-f', 'lavfi', '-i', audio, '-c:a', 'aac'] : []),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file]);
  return { file, sheet: join(dir, 'qa', 'sheet.jpg') };
}

test('the rendered streams are decoded to the last frame and a contact sheet is written', async () => {
  const { file, sheet } = await fixture();
  const result = await verifyOutput(file, spec, sheet);
  expect(result).toMatchObject({ ...spec, errors: [], warnings: [], frames: 30, sheet, silences: 0, freezes: 0, black: 0 });
  expect(result.lufs).toBeGreaterThan(-20);
  expect(result.peak).toBeLessThan(0);
  expect(readFileSync(sheet).subarray(0, 3).toString('hex')).toBe('ffd8ff');
  const bad = await verifyOutput(file, { width: 80, height: 160, fps: 24, duration: 3 }, sheet);
  for (const expected of ['尺寸', '幀率', '片長', '幀數']) expect(bad.errors.join()).toContain(expected);
});

test('intentional pauses and photo holds are warnings, not automatic rejection', async () => {
  const { file, sheet } = await fixture('color=c=red:s=90x160:r=15:d=2', tone + ",volume=0:enable='gte(t,1)'");
  const result = await verifyOutput(file, spec, sheet);
  expect(result).toMatchObject({ errors: [], frames: 30, freezes: 1, silences: 1 });
  expect(result.warnings.join()).toContain('靜止畫面');
});

test('dialogue motion checks the video window separately from moving graphics', async () => {
  const { file, sheet } = await fixture(motion + ',drawbox=x=0:y=40:w=90:h=80:color=red:t=fill');
  const motionFrame = [0,.3,1,.4];
  const result = await verifyOutput(file, { ...spec, motionFrame }, sheet);
  expect(result).toMatchObject({ errors: [], frames: 30, freezes: 1, black: 0, motionFrame });
  const full = await verifyOutput(file, { ...spec, motionFrame: [0,0,2,2] }, sheet);
  expect(full).toMatchObject({ errors: [], frames: 30, freezes: 0 });
  expect(full.motionFrame).toBeUndefined();
});

test('fully black or inaudible exports fail even with two playable streams', async () => {
  const { file, sheet } = await fixture('color=c=black:s=90x160:r=15:d=2', 'anullsrc=r=48000:cl=stereo:d=2');
  const result = await verifyOutput(file, spec, sheet);
  expect(result.errors.join()).toContain('全片黑畫面');
  expect(result.errors.join()).toContain('全片無聲');
  expect(result.silences).toBe(1);
});

test('truncated audio, missing audio, unreadable movies and cancellation do not pass', async () => {
  const short = await fixture(motion, 'sine=d=1');
  expect((await verifyOutput(short.file, spec, short.sheet)).errors.join()).toContain('影音長度');
  const { file, sheet } = await fixture(motion, null);
  expect((await verifyOutput(file, spec, sheet)).errors.join()).toContain('缺少音軌');
  writeFileSync(file, 'not a movie');
  expect((await verifyOutput(file, spec, sheet)).errors.join()).toContain('驗片失敗');
  await expect(verifyOutput(file, spec, sheet, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
})
