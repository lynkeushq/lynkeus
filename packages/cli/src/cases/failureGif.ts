/**
 * A GIF of the seconds before a failure, cut from the case's film, small enough to sit in a pull request comment:
 * what led to it is seen without opening a film. Made with ffmpeg, and only where there is a film to cut.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const GIF_FILE = 'before-failure.gif';
export const GIF_CAP_BYTES = 1024 * 1024;
const SECONDS_BEFORE = 4;

// Tried in order until one fits: smaller and choppier before giving up.
const SIZES = [
  { width: 270, fps: 8 },
  { width: 240, fps: 6 },
  { width: 200, fps: 4 },
] as const;

export type Ffmpeg = (args: string[]) => void;

const ffmpeg: Ffmpeg = (args) => {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'ignore', timeout: 60_000 });
};

/** The GIF's path, or undefined when there is no ffmpeg, the film cannot be read or no size fits the cap. */
export const failureGif = (film: string, failedAtS: number, run: Ffmpeg = ffmpeg, cap = GIF_CAP_BYTES): string | undefined => {
  const out = path.join(path.dirname(film), GIF_FILE);
  const start = Math.max(0, failedAtS - SECONDS_BEFORE);
  const length = Math.max(1, failedAtS - start + 0.5);
  for (const { width, fps } of SIZES) {
    try {
      run([
        '-ss',
        start.toFixed(2),
        '-t',
        length.toFixed(2),
        '-i',
        film,
        '-vf',
        `fps=${fps},scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
        '-loop',
        '0',
        out,
      ]);
      if (fs.statSync(out).size <= cap) return out;
    } catch {
      break;
    }
  }
  fs.rmSync(out, { force: true });
  return undefined;
};
