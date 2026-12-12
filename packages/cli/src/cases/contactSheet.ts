/**
 * A case's frames on one small image, each numbered with its step, for whoever reads the run: an agent that opens
 * full-size frames, or builds a sheet of its own at full size, pays for them many times over.
 */
import fs from 'node:fs';
import path from 'node:path';

import type { StepReport } from './runner.js';

type Steps = { steps: Pick<StepReport, 'screenshot' | 'status'>[] };

export const CONTACT_SHEET = 'contact.jpg';

// About 1,100 tokens to a model that reads images by area, and never past what it would scale down anyway.
const MAX_AREA = 900_000;
const MAX_EDGE = 1560;
const MAX_THUMB = 180;
const LABEL = 18;
const GAP = 6;

type Frame = { steps: number[]; file: string; failed: boolean };

/** Each frame once, with the steps that share it (a look at an unchanged screen keeps the frame before). */
export const framesFor = (report: Steps): Frame[] => {
  const out: Frame[] = [];
  report.steps.forEach((step, i) => {
    if (!step.screenshot || !fs.existsSync(step.screenshot)) return;
    const last = out.at(-1);
    if (last?.file === step.screenshot) {
      last.steps.push(i + 1);
      last.failed ||= step.status === 'failed';
    } else out.push({ steps: [i + 1], file: step.screenshot, failed: step.status === 'failed' });
  });
  return out;
};

/** How many columns and how wide each thumbnail, so `count` frames of `aspect` (height over width) stay small. */
export const layout = (count: number, aspect: number): { width: number; cols: number } => {
  for (let width = MAX_THUMB; width > 40; width -= 4) {
    const cell = Math.round(width * aspect) + LABEL + GAP;
    const cols = Math.min(count, Math.max(1, Math.floor((MAX_EDGE - GAP) / (width + GAP))));
    // The fewest columns that keep the sheet inside the edges and the area: a squarer sheet reads better.
    for (let c = 1; c <= cols; c++) {
      const w = c * (width + GAP) + GAP;
      const h = Math.ceil(count / c) * cell + GAP;
      if (h <= MAX_EDGE && w <= MAX_EDGE && w * h <= MAX_AREA && (w >= h * 0.7 || c === cols)) return { width, cols: c };
    }
  }
  return { width: 40, cols: Math.min(count, Math.floor(MAX_EDGE / (40 + GAP))) };
};

type Sharp = (
  input?: unknown,
  options?: unknown,
) => {
  metadata: () => Promise<{ width?: number; height?: number }>;
  resize: (width: number, height: number, options?: unknown) => { png: () => { toBuffer: () => Promise<Buffer> } };
  composite: (layers: unknown[]) => { jpeg: (options: unknown) => { toFile: (file: string) => Promise<unknown> } };
};

// sharp is optional: without it there is no sheet, and the frames are where they always are.
const load = async (): Promise<Sharp | undefined> => {
  const name = 'sharp';
  return import(name).then((m: { default: Sharp }) => m.default).catch(() => undefined);
};

const svg = (width: number, text: string, failed: boolean) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${LABEL}"><rect width="${width}" height="${LABEL}" fill="${failed ? '#c62828' : '#e8e8ee'}"/><text x="4" y="13" font-family="sans-serif" font-size="12" fill="${failed ? '#fff' : '#111'}">${text}</text></svg>`,
  );

/** Writes `<dir>/contact.jpg` for one case's frames; undefined when there are none or the image tools are missing. */
export const contactSheet = async (report: Steps, dir: string): Promise<{ file: string; frames: number; bytes: number } | undefined> => {
  const frames = framesFor(report);
  const sharp = frames.length ? await load() : undefined;
  if (!sharp) return undefined;
  try {
    const first = await sharp(frames[0]!.file).metadata();
    const aspect = (first.height ?? 2) / (first.width ?? 1);
    const { width, cols } = layout(frames.length, aspect);
    const height = Math.round(width * aspect);
    const cellH = height + LABEL + GAP;
    const sheetW = cols * (width + GAP) + GAP;
    const sheetH = Math.ceil(frames.length / cols) * cellH + GAP;
    const layers: unknown[] = [];
    for (const [i, frame] of frames.entries()) {
      const left = GAP + (i % cols) * (width + GAP);
      const top = GAP + Math.floor(i / cols) * cellH;
      const steps = frame.steps.length > 1 ? `${frame.steps[0]}–${frame.steps.at(-1)}` : `${frame.steps[0]}`;
      layers.push({ input: svg(width, `${steps}${frame.failed ? ' ✗ failed' : ''}`, frame.failed), left, top });
      layers.push({ input: await sharp(frame.file).resize(width, height, { fit: 'contain', background: '#808080' }).png().toBuffer(), left, top: top + LABEL });
    }
    const file = path.join(dir, CONTACT_SHEET);
    fs.mkdirSync(dir, { recursive: true });
    await sharp({ create: { width: sheetW, height: sheetH, channels: 3, background: '#808080' } })
      .composite(layers)
      .jpeg({ quality: 68, mozjpeg: true })
      .toFile(file);
    return { file, frames: frames.length, bytes: fs.statSync(file).size };
  } catch {
    // A frame this build of libvips cannot read leaves the case without a sheet, not the evidence without an answer.
    return undefined;
  }
};
