/**
 * The frames of a run of the base branch, kept per target, case and step, so a pull request's failure can be shown
 * beside the same step as it passed there. `ci --keep-base-frames` on the base branch writes them; a pull request run
 * copies the failed step's frame into its run folder, where it is uploaded like any other.
 */
import fs from 'node:fs';
import path from 'node:path';

import { caseArtifactId } from './format.js';
import type { CaseReport } from './runner.js';

export const BASE_FRAMES_DIR = '.lynkeus/base-frames';

type Index = Record<string, string>;

const folder = (dir: string, target: string, id: string) => path.join(dir, target, caseArtifactId(id));
// A step is told by its place and its label: a case edited since has no frame to compare.
const key = (index: number, step: string) => `${index} ${step}`;

/** Keeps a passing case's frames, replacing what an earlier run kept of it on this target. */
export const keepFrames = (dir: string, target: string, report: Pick<CaseReport, 'id' | 'result' | 'steps'>): void => {
  if (report.result !== 'passed' || !report.steps.some((s) => s.screenshot)) return;
  const at = folder(dir, target, report.id);
  fs.rmSync(at, { recursive: true, force: true });
  fs.mkdirSync(at, { recursive: true });
  const index: Index = {};
  report.steps.forEach((s, i) => {
    if (!s.screenshot || !fs.existsSync(s.screenshot)) return;
    const name = `${i + 1}${path.extname(s.screenshot)}`;
    fs.copyFileSync(s.screenshot, path.join(at, name));
    index[key(i, s.step)] = name;
  });
  fs.writeFileSync(path.join(at, 'index.json'), `${JSON.stringify(index)}\n`);
};

/** Copies the base run's frame of the step that failed into `into`, and names it on that step. */
export const attachBaseFrame = (dir: string, target: string, report: Pick<CaseReport, 'id' | 'result' | 'steps'>, into: string): void => {
  const i = report.steps.findIndex((s) => s.status === 'failed');
  const step = report.steps[i];
  if (report.result !== 'failed' || !step) return;
  const at = folder(dir, target, report.id);
  let index: Index;
  try {
    index = JSON.parse(fs.readFileSync(path.join(at, 'index.json'), 'utf8')) as Index;
  } catch {
    return;
  }
  const name = index[key(i, step.step)];
  if (!name || !fs.existsSync(path.join(at, name))) return;
  fs.mkdirSync(into, { recursive: true });
  const copy = path.join(into, `base-${name}`);
  fs.copyFileSync(path.join(at, name), copy);
  step.baseScreenshot = copy;
};
