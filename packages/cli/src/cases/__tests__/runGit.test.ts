import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { gitOf } from '../runfile.js';

const CI = ['GITHUB_HEAD_REF', 'GITHUB_REF_NAME', 'GITHUB_REF', 'GITHUB_BASE_REF', 'GITHUB_EVENT_PATH'];

const withEnv = <T>(env: Record<string, string>, fn: () => T): T => {
  const before = CI.map((k) => [k, process.env[k]] as const);
  for (const k of CI) delete process.env[k];
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test('a run says which commits, trees and merged pull requests its code has, and the pull request and base it is for', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-git-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ana', '-c', 'user.email=ana@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  const commit = (file: string, subject: string) => {
    fs.writeFileSync(path.join(root, file), subject);
    git('add', '.');
    git('commit', '-m', subject);
  };
  try {
    git('init', '-b', 'main');
    commit('a', 'Start');
    commit('b', 'Smaller button (#12)');
    commit('c', 'Merge pull request #15 from ana/gift');
    commit('d', 'Say (#3) in the middle');
    git('checkout', '-b', 'theirs');
    commit('e', 'Not merged (#99)');
    const theirs = git('rev-parse', '--short', 'HEAD');
    git('checkout', '-b', 'mine', 'main');
    commit('f', 'Mine');
    git('update-ref', 'refs/remotes/origin/main', 'main');
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

    const said = withEnv({}, () => gitOf(root))!;
    assert.equal(said.base, 'main');
    assert.equal(said.pr, undefined);
    assert.equal(said.tree, git('log', '-1', '--format=%t'));
    assert.deepEqual(said.contains?.prs, [15, 12]);
    assert.equal(said.contains?.commits.length, 5);
    assert.equal(said.contains?.commits[0], said.commit);
    assert.equal(said.contains?.trees[0], said.tree);
    assert.ok(!said.contains?.commits.includes(theirs));
    assert.ok(!JSON.stringify(said).includes('Smaller button'), 'a commit’s words stay on the machine');

    const ci = withEnv({ GITHUB_HEAD_REF: 'mine', GITHUB_REF: 'refs/pull/42/merge', GITHUB_REF_NAME: '42/merge', GITHUB_BASE_REF: 'develop' }, () =>
      gitOf(root),
    )!;
    assert.deepEqual([ci.branch, ci.pr, ci.base], ['mine', 42, 'develop']);

    const event = path.join(root, '.git', 'event.json');
    fs.writeFileSync(event, JSON.stringify({ repository: { default_branch: 'trunk' } }));
    assert.equal(withEnv({ GITHUB_EVENT_PATH: event, GITHUB_REF: 'refs/heads/trunk', GITHUB_REF_NAME: 'trunk' }, () => gitOf(root))?.base, 'trunk');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
