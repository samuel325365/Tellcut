import { join } from 'node:path';
import { chromeSpec, claudeEnv, CODEX, DepError, FFMPEG, locate, need, onPathDirs, pythonEnv, UV, type LookupEnv } from './deps.ts';

const fake = (files: string[], env: NodeJS.ProcessEnv = {}): LookupEnv =>
  ({ env: { PATHEXT: '.EXE;.CMD', ...env }, exists: (p) => files.includes(p), vendorDir: 'V:\\tellcut\\vendor', platform: 'win32' });
const mac = (files: string[], env: NodeJS.ProcessEnv = {}): LookupEnv =>
  ({ env: { HOME: '/Users/u', ...env }, exists: (p) => files.includes(p), vendorDir: '/t/tellcut/vendor', platform: 'darwin' });

test('the environment variable wins, then tellcut/vendor, then PATH', () => {
  const vendored = join('V:\\tellcut\\vendor', 'ffmpeg', 'bin', 'ffmpeg.exe'), onPath = join('C:\\tools', 'ffmpeg.exe');
  expect(locate(FFMPEG, fake([vendored, onPath], { TELLCUT_FFMPEG: 'D:\\mine\\ffmpeg.exe', PATH: 'C:\\tools' }))).toEqual({ path: 'D:\\mine\\ffmpeg.exe', from: 'env' });
  expect(locate(FFMPEG, fake([vendored, onPath], { PATH: 'C:\\tools' }))).toEqual({ path: vendored, from: 'vendor' });
  expect(locate(FFMPEG, fake([onPath], { PATH: 'C:\\nothing;C:\\tools' }))).toEqual({ path: onPath, from: 'path' });
});

test('PATH is searched with the Windows extensions', () => {
  expect(onPathDirs('uv', fake([join('C:\\bin', 'uv.exe')], { PATH: 'C:\\bin' }))).toBe(join('C:\\bin', 'uv.exe'));
  expect(onPathDirs('claude', fake([join('C:\\npm', 'claude.cmd')], { PATH: 'C:\\npm' }))).toBe(join('C:\\npm', 'claude.cmd'));
  expect(onPathDirs('uv', fake([], { PATH: 'C:\\bin' }))).toBeNull();
});

test('Codex accepts a custom executable path or the platform CLI on PATH', () => {
  const cmd = join('C:\\npm', 'codex.cmd');
  expect(locate(CODEX, fake([cmd], { PATH: 'C:\\npm' }))).toEqual({ path: cmd, from: 'path' });
  expect(locate(CODEX, mac(['/bin/codex'], { PATH: '/bin' }))).toEqual({ path: '/bin/codex', from: 'path' });
  expect(locate(CODEX, mac([], { TELLCUT_CODEX: '/my tools/codex' }))).toEqual({ path: '/my tools/codex', from: 'env' });
});

test('Chrome is found in Program Files, Program Files (x86) or the user\'s own install, never from PATH', () => {
  const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', PATH: 'C:\\bin' };
  const user = join('C:\\Users\\u\\AppData\\Local', 'Google', 'Chrome', 'Application', 'chrome.exe');
  const l = fake([user, join('C:\\bin', 'chrome.exe')], env);
  expect(locate(chromeSpec(l), l)).toEqual({ path: user, from: 'known' });
  const none = fake([join('C:\\bin', 'chrome.exe')], env);
  expect(locate(chromeSpec(none), none)).toBeNull();
});

test('on macOS the vendored programs have no .exe and PATH is split on colons', () => {
  // macOS paths whatever system runs the test: the lookup joins them by the rules of the platform it is given
  const vendored = '/t/tellcut/vendor/uv/uv', brew = '/opt/homebrew/bin/ffmpeg';
  expect(locate(UV, mac([vendored]))).toEqual({ path: vendored, from: 'vendor' });
  expect(locate(FFMPEG, mac([brew], { PATH: '/usr/bin:/opt/homebrew/bin' }))).toEqual({ path: brew, from: 'path' });
  // Homebrew's ffmpeg-full (with vid.stab) is keg-only: found in its own folder, ahead of the plain ffmpeg on PATH
  // (its folders are known only on a real Mac)
  const full = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
  if (process.platform === 'darwin') expect(locate(FFMPEG, mac([brew, full], { PATH: '/opt/homebrew/bin' }))).toEqual({ path: full, from: 'known' });
  expect(onPathDirs('claude', mac(['/Users/u/.local/bin/claude.cmd'], { PATH: '/Users/u/.local/bin' }))).toBeNull();
});

test('on macOS Chrome is found in /Applications or ~/Applications, never from PATH', () => {
  const sys = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', own = '/Users/u/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  for (const p of [sys, own]) { const l = mac([p]); expect(locate(chromeSpec(l), l)).toEqual({ path: p, from: 'known' }); }
  const none = mac(['/usr/local/bin/chrome'], { PATH: '/usr/local/bin' });
  expect(locate(chromeSpec(none), none)).toBeNull();
});

test('a missing program is an error that says how to get it', () => {
  expect(() => need(UV, fake([], { PATH: '' }))).toThrow(DepError);
  expect(() => need(UV, fake([], { PATH: '' }))).toThrow(/找不到 uv：.*npm run setup.*TELLCUT_UV/);
});

test('a models folder of the user\u2019s own (TELLCUT_MODELS_DIR) also holds the Hugging Face cache; HF_HOME set on purpose still wins', () => {
  expect(pythonEnv({ TELLCUT_MODELS_DIR: 'D:\models' }).HF_HOME).toBe(join('D:\models', 'hf'));
  expect(pythonEnv({ TELLCUT_MODELS_DIR: 'D:\models', HF_HOME: 'E:\hf' }).HF_HOME).toBe('E:\hf');
});

test("claude runs without the calling session's variables but keeps the user's own login and setup", () => {
  const env = claudeEnv({ PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'k',
    CLAUDE_CONFIG_DIR: 'c', CLAUDE_CODE_GIT_BASH_PATH: 'b', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1' });
  expect(env).toEqual({ PATH: 'p', CLAUDE_CONFIG_DIR: 'c', CLAUDE_CODE_GIT_BASH_PATH: 'b', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1' });
});

test('a shell set up for an API gateway does not carry it into claude: no other key, endpoint or model than the login’s', () => {
  const env = claudeEnv({ PATH: 'p', ANTHROPIC_AUTH_TOKEN: 'gw', ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_MODEL: 'm', ANTHROPIC_SMALL_FAST_MODEL: 's',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'd', ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'n', ANTHROPIC_CUSTOM_MODEL_OPTION: 'o', ANTHROPIC_CUSTOM_HEADERS: 'h', anthropic_base_url: 'x', ANTHROPIC_VERTEX_PROJECT_ID: 'v', ANTHROPIC_BEDROCK_BASE_URL: 'bb' });
  expect(env).toEqual({ PATH: 'p', ANTHROPIC_VERTEX_PROJECT_ID: 'v', ANTHROPIC_BEDROCK_BASE_URL: 'bb' });   // what the kept Bedrock/Vertex switches need
});
