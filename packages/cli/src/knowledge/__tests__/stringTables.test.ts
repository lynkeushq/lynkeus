import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { coverageOf, impactOf, withTextCases } from '../../cases/coverage.js';
import type { Case } from '../../cases/format.js';
import { reachOfChanges } from '../../commands/map.js';
import { readStringTable } from '../../runtimes/react-native/strings.js';
import {
  casesNamingText,
  diffStringTables,
  icuVariants,
  jsonStringTable,
  mayBeStringTableJson,
  mentionsText,
  namesKey,
  narrowStringTables,
} from '../stringTables.js';
import { changedSources } from '../../commands/map.js';
import type { ScreenGraph } from '../types.js';

const EN = `import demoEn from "./demo-en"

const en = {
  common: { ok: "OK!", cancel: "Cancel" },
  welcomeScreen: { readyForLaunch: "Your app, almost ready for launch!" },
  demoCommunityScreen: { title: "Community", tagLine: "Plug in to Infinite Red's community" },
  ...demoEn,
}

export default en
export type Translations = typeof en
`;

const entriesOf = async (source: string, file: string) => {
  const read = await readStringTable(source, file);
  return Array.isArray(read) ? read : undefined;
};

test('a file of object literals of strings is a string table, read by table and key path', async () => {
  const entries = await entriesOf(EN, 'app/i18n/en.ts');
  assert.deepEqual(
    entries?.map((e) => `${e.table}:${e.key.join('.')}=${e.value}`),
    [
      'en:common.ok=OK!',
      'en:common.cancel=Cancel',
      'en:welcomeScreen.readyForLaunch=Your app, almost ready for launch!',
      'en:demoCommunityScreen.title=Community',
      "en:demoCommunityScreen.tagLine=Plug in to Infinite Red's community",
    ],
  );
  const constant = await entriesOf(
    `export const strings = { 'home': { title: \`Home\` } } as const;\nexport default { other: 'x' } satisfies Record<string, string>;`,
    's.ts',
  );
  assert.deepEqual(
    constant?.map((e) => `${e.table}:${e.key.join('.')}`),
    ['strings:home.title', 'default:other'],
  );
});

test('a file that computes anything is not a string table; one of tables with a leaf that is no string says which', async () => {
  for (const source of [
    `export const t = (k: string) => k;\nconst en = { a: 'b' };`,
    `export * from './other';\nconst en = { a: 'b' };`,
    `const n = 3;`,
    `import x from 'y';`,
  ])
    assert.equal(await readStringTable(source, 'x.ts'), undefined, source);
  for (const [source, why] of [
    [`const en = { a: 'b', n: 1 };`, 'en.n is a number'],
    [`const en = { a: 'b', [key]: 'c' };`, 'en has a computed key'],
    [`const en = { a: 'b', b };`, 'en has a method or shorthand'],
    [`const en = { a: \`x\${y}\` };`, 'en.a is a template with a placeholder'],
    [`const en = { tips: ['a', count] };`, 'en.tips.1 is not a string'],
  ])
    assert.deepEqual(await readStringTable(source!, 'x.ts'), { why }, source);
});

test('arrays of strings in a table, and objects inside them, are read by position', async () => {
  const entries = await entriesOf(
    `export const strings = {\n  books: { retry: 'Try again' },\n  tips: { items: ['Read daily', 'Keep a list', { title: 'Share' }] },\n};\n`,
    'src/strings.ts',
  );
  assert.deepEqual(
    entries?.map((e) => `${e.key.join('.')}=${e.value}`),
    ['books.retry=Try again', 'tips.items.0=Read daily', 'tips.items.1=Keep a list', 'tips.items.2.title=Share'],
  );
});

test('a table holding a list still narrows a changed string; one it cannot read says why every importer counts', async () => {
  const strings = (retry: string, extra = '') =>
    `export const strings = {\n  books: { retry: '${retry}' },\n  tips: { items: ['Read daily', 'Keep a list'] },${extra}\n};\n`;
  const app = graph(
    { 'src/strings.ts': [], 'src/Books.tsx': ['src/strings.ts'], 'src/Tips.tsx': ['src/strings.ts'] },
    { Books: 'src/Books.tsx', Tips: 'src/Tips.tsx' },
  );
  const screens = { 'src/Books.tsx': '<Button title={strings.books.retry} />', 'src/Tips.tsx': 'strings.tips.items.map((t) => <Text>{t}</Text>)' };
  const narrowed = await narrowStringTables(
    ['src/strings.ts'],
    app,
    reading({ ...screens, 'src/strings.ts': strings('Retry') }, { 'src/strings.ts': strings('Try again') }),
  );
  assert.deepEqual(narrowed.files, ['src/Books.tsx']);
  assert.match(narrowed.notes[0]!, /only strings changed \(books\.retry\)/);
  const counted = await narrowStringTables(
    ['src/strings.ts'],
    app,
    reading({ ...screens, 'src/strings.ts': strings('Retry', ' max: 5,') }, { 'src/strings.ts': strings('Try again', ' max: 5,') }),
  );
  assert.deepEqual(counted.files, ['src/strings.ts']);
  assert.deepEqual(counted.notes, ['src/strings.ts: not read as a string table (strings.max is a number), so every importer counts']);
});

test('a changed text another key of the table also holds is said, for the key used on the same screen', async () => {
  const strings = (retry: string) => `export const strings = {\n  books: { retry: '${retry}', again: 'Retry', other: 'Retry' },\n};\n`;
  const app = graph(
    { 'src/strings.ts': [], 'src/Books.tsx': ['src/strings.ts'], 'src/Tips.tsx': ['src/strings.ts'] },
    { Books: 'src/Books.tsx', Tips: 'src/Tips.tsx' },
  );
  const screens = {
    'src/Books.tsx': '<Button title={strings.books.retry} /><Button title={strings.books.again} />',
    'src/Tips.tsx': '<Text>{strings.books.other}</Text>',
  };
  const narrowed = await narrowStringTables(
    ['src/strings.ts'],
    app,
    reading({ ...screens, 'src/strings.ts': strings('Try again') }, { 'src/strings.ts': strings('Retry') }),
  );
  const before = narrowed.texts.find((t) => t.text === 'Retry');
  // books.other is named only on another screen: not the one showing the changed key.
  assert.deepEqual(before?.alsoShownBy, ['books.again']);
  assert.equal(narrowed.texts.find((t) => t.text === 'Try again')?.alsoShownBy, undefined);
  const cases = [kase('retry', [{ verb: 'app.see', value: 'Retry' }])];
  const impact = withTextCases(impactOf([], coverageOf(cases, ['Books'])), cases, narrowed.texts);
  assert.equal(impact.cases[0]!.note, 'another key on this screen shows the same text: books.again');
});

test('a diff of two readings names the strings added, removed and rewritten', () => {
  const e = (key: string, value: string) => ({ table: 'en', key: key.split('.'), value });
  assert.deepEqual(diffStringTables([e('a.b', 'One'), e('a.c', 'Two'), e('d', 'Gone')], [e('a.b', 'One'), e('a.c', 'Deux'), e('n', 'New')]), [
    { key: ['a', 'c'], before: 'Two', after: 'Deux' },
    { key: ['n'], after: 'New' },
    { key: ['d'], before: 'Gone' },
  ]);
});

test('a source names a key as a string, a member chain or a literal prefix of a built key', () => {
  const key = ['demoCommunityScreen', 'title'];
  assert.ok(namesKey('<Screen titleTx="demoCommunityScreen:title" />', key));
  assert.ok(namesKey("translate('demoCommunityScreen.title')", key));
  assert.ok(namesKey('t(`demoCommunityScreen/title`)', key));
  assert.ok(namesKey('const s = strings.demoCommunityScreen.title', key));
  assert.ok(namesKey('const s = strings?.demoCommunityScreen?.title', key));
  assert.ok(namesKey('t(`demoCommunityScreen.$' + '{which}`)', key));
  assert.ok(namesKey("t('demoCommunityScreen.' + which)", key));
  assert.ok(!namesKey('<Screen titleTx="demoCommunityScreen:tagLine" />', key));
  assert.ok(!namesKey('demoCommunityScreen.titleLong', key));
  assert.ok(!namesKey("t('demoCommunityScreen.title.more')", key));
});

test('a key under a namespace or key prefix the file binds is named by the rest of it', () => {
  const key = ['screens', 'profile', 'security', 'changePin'];
  assert.ok(namesKey("const { t } = useTranslation('screens.profile.security');\n<Text>{t('changePin')}</Text>", key));
  assert.ok(namesKey("const { t } = useTranslation(['screens']);\nt('profile.security.changePin')", key));
  assert.ok(namesKey("useTranslation('screens', { keyPrefix: 'profile.security' }); t('changePin')", key));
  assert.ok(namesKey("export default withTranslation('screens.profile')(Security); t('security.changePin')", key));
  assert.ok(namesKey("t('screens:profile.security.changePin')", key));
  assert.ok(!namesKey("useTranslation('screens.settings'); t('changePin')", key));
  assert.ok(!namesKey("useTranslation('screens.profile.security'); t('changePinCode')", key));
});

const graph = (files: Record<string, string[]>, screens: Record<string, string>): Pick<ScreenGraph, 'files' | 'screens'> => ({
  files: Object.fromEntries(Object.entries(files).map(([f, imports]) => [f, { selectors: [], navigates: [], imports }])),
  screens: Object.fromEntries(Object.entries(screens).map(([route, file]) => [route, { route, component: route, file, declaredIn: 'nav.tsx' }])),
});

const APP = graph(
  {
    'app/i18n/en.ts': [],
    'app/i18n/i18n.ts': ['app/i18n/en.ts'],
    'app/components/Text.tsx': ['app/i18n/i18n.ts'],
    'app/screens/Community.tsx': ['app/components/Text.tsx'],
    'app/screens/Welcome.tsx': ['app/components/Text.tsx'],
    'app/screens/Articles.tsx': ['app/components/Text.tsx'],
  },
  { Community: 'app/screens/Community.tsx', Welcome: 'app/screens/Welcome.tsx', Articles: 'app/screens/Articles.tsx' },
);
const SOURCES: Record<string, string> = {
  'app/i18n/en.ts': EN.replace('title: "Community"', 'title: "Meet the community"'),
  'app/i18n/i18n.ts': 'import en from "./en"',
  'app/components/Text.tsx': 'export const Text = ({ tx }) => translate(tx)',
  'app/screens/Community.tsx': '<Text tx="demoCommunityScreen:title" /><Text tx="demoCommunityScreen:tagLine" />',
  'app/screens/Welcome.tsx': '<Text tx="welcomeScreen:readyForLaunch" />',
  'app/screens/Articles.tsx': '<Text text="Articles" />',
};
const reading = (now: Record<string, string>, before: Record<string, string>) => ({
  now: (f: string) => now[f],
  before: (f: string) => before[f],
  table: readStringTable,
});

test('a changed translation reaches the files that name its key, with its old and new text', async () => {
  const narrowed = await narrowStringTables(['app/i18n/en.ts', 'app/screens/Articles.tsx'], APP, reading(SOURCES, { ...SOURCES, 'app/i18n/en.ts': EN }));
  assert.deepEqual(narrowed.files.sort(), ['app/screens/Articles.tsx', 'app/screens/Community.tsx']);
  assert.deepEqual(
    narrowed.texts.map((t) => t.text),
    ['Community', 'Meet the community'],
  );
  assert.equal(narrowed.notes.length, 1);
  assert.match(narrowed.notes[0]!, /^app\/i18n\/en\.ts: only strings changed \(demoCommunityScreen\.title\)/);
});

test('a changed string no file names, whole or under the namespace it binds, keeps every importer, and says why', async () => {
  // A key read from a variable: nothing names it.
  const now = { ...SOURCES, 'app/screens/Community.tsx': 'const { t } = useTranslation(); const k = pick(); t(k)' };
  const narrowed = await narrowStringTables(['app/i18n/en.ts'], APP, reading(now, { ...now, 'app/i18n/en.ts': EN }));
  assert.deepEqual(narrowed.files, ['app/i18n/en.ts']);
  // Under the namespace the screen binds, the rest of the key names it.
  const bound = { ...SOURCES, 'app/screens/Community.tsx': 'const { t } = useTranslation("demoCommunityScreen"); t("title")' };
  const named = await narrowStringTables(['app/i18n/en.ts'], APP, reading(bound, { ...bound, 'app/i18n/en.ts': EN }));
  assert.deepEqual(named.files, ['app/screens/Community.tsx']);
  assert.deepEqual(narrowed.texts, []);
  assert.equal(
    narrowed.notes[0],
    'app/i18n/en.ts: a string table, but no file names `demoCommunityScreen.title` by its whole key, nor by the rest of it under a namespace it binds, so every importer counts',
  );
});

test('code, a new file, an unchanged file and a file that was code at the base all keep every importer', async () => {
  const code = 'export const translate = (k) => k';
  const narrowed = await narrowStringTables(
    ['app/i18n/i18n.ts', 'app/i18n/new.ts', 'app/i18n/same.ts', 'app/i18n/was-code.ts'],
    APP,
    reading(
      { 'app/i18n/i18n.ts': code, 'app/i18n/new.ts': EN, 'app/i18n/same.ts': EN, 'app/i18n/was-code.ts': EN },
      { 'app/i18n/i18n.ts': `${code}\n`, 'app/i18n/same.ts': EN, 'app/i18n/was-code.ts': code },
    ),
  );
  assert.deepEqual(narrowed.files, ['app/i18n/i18n.ts', 'app/i18n/new.ts', 'app/i18n/same.ts', 'app/i18n/was-code.ts']);
  assert.deepEqual(narrowed.notes, ['app/i18n/was-code.ts: a string table now, but not at the base, so every importer counts']);
});

test('a step names a text when it is that text, holds it, or asks for part of it, placeholders aside', () => {
  assert.ok(mentionsText('Community', 'Community'));
  assert.ok(mentionsText('Welcome back, Ana!', 'Welcome back, {{name}}!'));
  assert.ok(mentionsText('community', 'Meet the community', true));
  assert.ok(mentionsText('Welcome back', 'Welcome back, {{name}}!', true));
  // The runner compares whole texts unless a step asks for part of one.
  assert.ok(!mentionsText('community', 'Meet the community'));
  assert.ok(!mentionsText('You first need to add funds', 'Add funds'));
  assert.ok(!mentionsText('Freeze card', 'Free'));
  assert.ok(mentionsText('Rewards 2% annual', 'Rewards {{apy}}% annual'));
  assert.ok(!mentionsText('Rewards rules', 'Rewards {{apy}}% annual'));
  // A number goes there: words in its place are another text.
  assert.ok(mentionsText('Send $10 via', 'Send {{amount, currency}} via'));
  assert.ok(mentionsText('Send {{u.amount}} via', 'Send {{amount,currency}} via'));
  assert.ok(!mentionsText('Send only coins via the main network', 'Send {{amount,currency}} via'));
  assert.ok(mentionsText('Sent by Ana via mail', 'Sent by {{name}} via mail'));
  assert.ok(mentionsText('Total: Add funds now', 'Add funds'));
  assert.ok(!mentionsText('Reward', 'Rewards earned'));
  assert.ok(!mentionsText('Articles', 'Community'));
  assert.ok(!mentionsText('a', 'a'));
});

test('only what a step looks for on screen names a text: a push title, a mock or what is typed does not', () => {
  const texts = [{ text: 'Rewards earned', file: 'assets/i18n/en.json' }];
  const cases = [
    kase('push', [{ verb: 'app.notification', value: { title: 'Rewards earned', body: 'You earned $5' } }]),
    kase('typed', [{ verb: 'app.type', value: { target: '#note', text: 'Rewards earned' } }]),
    kase('mocked', [{ verb: 'app.mock', value: { 'GET /api/rewards': { body: { title: 'Rewards earned' } } } }]),
    kase('seen', [{ verb: 'app.see', value: 'Rewards earned' }]),
    kase('part', [{ verb: 'app.see', value: { text: 'Rewards', contains: true } }]),
    kase('whole-only', [{ verb: 'app.see', value: 'Rewards' }]),
    kase('typed-into', [{ verb: 'app.type', value: { target: 'Rewards earned', text: 'x' } }]),
  ];
  assert.deepEqual(
    casesNamingText(cases, texts).map((h) => h.case.id),
    ['seen', 'part', 'typed-into'],
  );
});

const kase = (id: string, steps: Case['steps']): Case => ({ file: `cases/${id}.md`, id, meta: {}, setup: [], teardown: [], steps });

test('impact adds the cases that check a changed text, and only those, to the ones its screens reach', () => {
  const cases = [
    kase('demo-tabs', [{ verb: 'app.see', value: { text: 'Community' } }]),
    kase('welcome', [{ verb: 'app.nav', value: 'Welcome' }]),
    kase('articles', [{ verb: 'app.see', value: 'Articles' }]),
  ];
  const texts = [
    { text: 'Meet the community', file: 'app/i18n/en.ts' },
    { text: 'Community', file: 'app/i18n/en.ts' },
  ];
  assert.deepEqual(
    casesNamingText(cases, texts).map((h) => h.case.id),
    ['demo-tabs'],
  );
  const coverage = coverageOf(cases, ['Welcome', 'Community', 'Articles']);
  const impact = withTextCases(impactOf([], coverage), cases, texts);
  assert.deepEqual(impact.cases, [
    {
      id: 'demo-tabs',
      file: 'cases/demo-tabs.md',
      routes: [],
      distance: 0,
      via: '"Community" in app/i18n/en.ts, named by its step app.see: "Community"',
    },
  ]);
  // The whole app is reached already: nothing to add.
  assert.equal(withTextCases(impactOf([], coverage, 'index.ts starts the app'), cases, texts).cases.length, 3);
});

test('reachOfChanges diffs a committed string table against the working tree and reaches only the screen naming the key', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-strings-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    for (const [f, text] of Object.entries({ ...SOURCES, 'app/i18n/en.ts': EN })) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'empty');
    git('add', '.');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'app');
    fs.writeFileSync(path.join(root, 'app/i18n/en.ts'), SOURCES['app/i18n/en.ts']!);
    const full = { ...APP, app: 'a', root, extractedAt: '', warnings: [] } as ScreenGraph;
    const runtime = { stringTable: readStringTable };
    const reach = await reachOfChanges(root, full, ['app/i18n/en.ts'], { base: 'main', runtime, relative: false });
    assert.deepEqual(
      reach.affected.map((a) => a.route),
      ['Community'],
    );
    assert.equal(reach.texts.length, 2);
    // The screen is reached by its strings alone: its other cases are not to run, only those naming the text.
    assert.deepEqual(reach.code, []);
    // A runtime with no string table reader, or a base git does not know, keeps every importer.
    const plain = await reachOfChanges(root, full, ['app/i18n/en.ts'], { base: 'main', runtime: {}, relative: false });
    assert.deepEqual(plain.affected.map((a) => a.route).sort(), ['Articles', 'Community', 'Welcome']);
    const unknown = await reachOfChanges(root, full, ['app/i18n/en.ts'], { base: 'nope', runtime, relative: false });
    assert.equal(unknown.affected.length, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a changed string counts for the cases naming its text, through a macro too, or the testID beside its key', async () => {
  const narrowed = await narrowStringTables(['app/i18n/en.ts'], APP, reading(SOURCES, { ...SOURCES, 'app/i18n/en.ts': EN }));
  assert.ok(narrowed.showing.includes(narrowed.files.at(-1)!));
  const step = (verb: string, value: unknown) => ({ verb, value });
  const cases = [
    { id: 'reads-it', file: 'cases/a.md', setup: [], steps: [step('app.openTab', null)] },
    { id: 'elsewhere', file: 'cases/b.md', setup: [], steps: [step('app.press', 'Articles')] },
  ];
  const text = narrowed.texts[0]!.text;
  assert.deepEqual(
    casesNamingText(cases, narrowed.texts, { 'app.openTab': [{ 'app.see': text }] }).map((h) => h.case.id),
    ['reads-it'],
  );
  const withId = await narrowStringTables(
    ['strings.ts'],
    {
      files: { 'strings.ts': { selectors: [], navigates: [], imports: [] }, 'Filter.tsx': { selectors: [], navigates: [], imports: ['strings.ts'] } },
      screens: {},
    },
    reading(
      {
        'strings.ts': "export default { article: { onlyFavorites: 'Show favorites only' } }",
        'Filter.tsx': '<View>\n  <Switch testID="favorites-switch" labelTx="article.onlyFavorites" />\n</View>',
      },
      { 'strings.ts': "export default { article: { onlyFavorites: 'Only Show Favorites' } }" },
    ),
  );
  assert.deepEqual(withId.ids, [{ id: 'favorites-switch', file: 'Filter.tsx' }]);
});

test('the testID beside a changed key is found where the file names the key under a namespace it binds', async () => {
  const source = (hook: string, label: string) =>
    `${hook}\nreturn <Row><Button testID="other" text={t('add')} /><Button\n  testID="withdraw-button"\n  text={${label}}\n  onPress={() => go('withdraw')}\n/></Row>`;
  const idsOf = async (hook: string, label: string) =>
    (
      await narrowStringTables(
        ['en.json'],
        { files: { 'Balance.tsx': { selectors: [], navigates: [], imports: [] } }, screens: {} },
        reading(
          { 'en.json': '{"home":{"balance":{"withdraw":"Cash out","add":"Add"}}}', 'Balance.tsx': source(hook, label) },
          { 'en.json': '{"home":{"balance":{"withdraw":"Withdraw","add":"Add"}}}' },
        ),
      )
    ).ids;
  const found = [{ id: 'withdraw-button', file: 'Balance.tsx' }];
  assert.deepEqual(await idsOf("const { t } = useTranslation('home.balance');", "t('withdraw', { zone: true })"), found);
  assert.deepEqual(await idsOf("const { t } = useTranslation('home', { keyPrefix: 'balance' });", "t('withdraw')"), found);
  assert.deepEqual(await idsOf('const { t } = useTranslation();', "t('home.balance.withdraw')"), found);
  assert.deepEqual(await idsOf("const { t } = useTranslation('home.cards');", "t('withdraw')"), []);
});

test('a route a case waits for, or a testID, is no text: it does not make the case check a changed string', () => {
  const step = (verb: string, value: unknown) => ({ verb, value });
  const cases = [
    { id: 'tabs', file: 'tabs.md', setup: [], steps: [step('app.wait', 'Books'), step('app.see', '#empty-state')] },
    { id: 'books-error', file: 'books-error.md', setup: [], steps: [step('app.see', { text: 'Could not load books' })] },
  ];
  const texts = [
    { text: 'Could not load books', file: 'src/strings.ts' },
    { text: 'Books are unavailable', file: 'src/strings.ts' },
  ];
  const routes = new Set(['Books', 'Genres']);
  assert.deepEqual(
    casesNamingText(cases, texts, {}, routes).map((hit) => hit.case.id),
    ['books-error'],
  );
});

test("a fixture's arguments name no text on screen: a word of a changed title in them does not make the case check it", () => {
  const step = (verb: string, value: unknown) => ({ verb, value });
  const cases = [
    { id: 'card', file: 'card.md', setup: [step('create_card', { user: 'u', card_type: 'virtual' })], steps: [step('app.press', '#card-open')] },
    { id: 'account', file: 'account.md', setup: [], steps: [step('app.see', { text: 'Virtual account in the US' })] },
  ];
  const hits = casesNamingText(cases, [{ text: 'Virtual account in the US', file: 'app/i18n/en.json' }]);
  assert.deepEqual(
    hits.map((h) => [h.case.id, h.step, h.named]),
    [['account', 'app.see', 'Virtual account in the US']],
  );
});

test('an ICU message shows each arm of its plurals and selects, and a step naming one of them names the message', () => {
  assert.deepEqual(icuVariants('{count} {count, plural, one {comment} other {comments}}'), ['{count} comment', '{count} comments']);
  assert.deepEqual(icuVariants('{n, plural, =0 {No files} one {# file} other {# files}} in {g, select, male {his} other {their}} folder'), [
    'No files in his folder',
    'No files in their folder',
    '{n} file in his folder',
    '{n} file in their folder',
    '{n} files in his folder',
    '{n} files in their folder',
  ]);
  assert.deepEqual(icuVariants('Plain text'), ['Plain text']);
  // A case checks "1 comment", and the table says "{count} {count, plural, one {comment} other {comments}}".
  assert.ok(mentionsText('1 comment', '{count} {count, plural, one {comment} other {comments}}'));
  assert.ok(!mentionsText('1 note', '{count} {count, plural, one {comment} other {comments}}'));
});

test('a JSON file of strings is a string table, and only a translation-like JSON file is looked at', () => {
  assert.deepEqual(jsonStringTable('{"posts.comments": "{count} comments", "nested": {"a": ["x", "y"]}}'), [
    { table: 'default', key: ['posts.comments'], value: '{count} comments' },
    { table: 'default', key: ['nested', 'a', '0'], value: 'x' },
    { table: 'default', key: ['nested', 'a', '1'], value: 'y' },
  ]);
  assert.equal(jsonStringTable('{"name": "app", "private": true}'), undefined);
  assert.equal(jsonStringTable('[1, 2]'), undefined);
  assert.ok(mayBeStringTableJson('assets/i18n/en.json'));
  for (const config of ['package.json', 'app.json', 'tsconfig.base.json', 'ios/Pods/x.json', 'node_modules/a/en.json', 'lynkeus.config.json'])
    assert.ok(!mayBeStringTableJson(config), config);
});

test('a changed JSON translation no file imports reaches the cases naming its old or new text, plural arms included', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-json-strings-'));
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    const files: Record<string, string> = {
      'assets/i18n/en.json': '{\n  "posts.comments": "{count} {count, plural, one {comment} other {comments}}",\n  "posts.follow": "Follow"\n}\n',
      'app/components/footer.tsx': "export const Footer = () => <FormattedText id='posts.comments' testID='post_footer.comment_count' />\n",
      'package.json': '{"name": "app"}\n',
    };
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'app');
    fs.writeFileSync(path.join(root, 'assets/i18n/en.json'), files['assets/i18n/en.json']!.replace('{comment} other {comments}', '{note} other {notes}'));
    fs.writeFileSync(path.join(root, 'package.json'), '{"name": "app2"}\n');
    const changed = changedSources(root, 'main', { pattern: /\.[cm]?[jt]sx?$/, relative: false });
    assert.deepEqual(changed, ['assets/i18n/en.json']);
    const graph = {
      app: 'a',
      root,
      extractedAt: '',
      warnings: [],
      screens: {},
      files: { 'app/components/footer.tsx': { selectors: [], navigates: [], imports: [] } },
    } as unknown as ScreenGraph;
    const reach = await reachOfChanges(root, graph, changed, { base: 'main', runtime: { stringTable: readStringTable }, relative: false });
    assert.deepEqual(
      reach.texts.map((t) => t.text),
      ['{count} {count, plural, one {comment} other {comments}}', '{count} {count, plural, one {note} other {notes}}'],
    );
    assert.deepEqual(reach.ids, [{ id: 'post_footer.comment_count', file: 'app/components/footer.tsx' }]);
    const thread = { id: 'comment-count', file: 'cases/comment-count.md', setup: [], steps: [{ verb: 'app.see', value: { text: '1 comment' } }] };
    const other = { id: 'follow', file: 'cases/follow.md', setup: [], steps: [{ verb: 'app.see', value: 'Follow' }] };
    assert.deepEqual(
      casesNamingText([thread, other], reach.texts).map((c) => c.case.id),
      ['comment-count'],
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a case naming another key whose text differs from the changed one only in letter case is not counted for it', async () => {
  const strings = (title: string) => `export const strings = {\n  card: { title: '${title}' },\n  home: { title: 'Account Summary' },\n};\n`;
  const app = graph(
    { 'src/strings.ts': [], 'src/Card.tsx': ['src/strings.ts'], 'src/Home.tsx': ['src/strings.ts'] },
    { Card: 'src/Card.tsx', Home: 'src/Home.tsx' },
  );
  const screens = { 'src/Card.tsx': '<Text>{strings.card.title}</Text>', 'src/Home.tsx': '<Text>{strings.home.title}</Text>' };
  const narrowed = await narrowStringTables(
    ['src/strings.ts'],
    app,
    reading({ ...screens, 'src/strings.ts': strings('Account overview') }, { 'src/strings.ts': strings('Account summary') }),
  );
  assert.deepEqual(narrowed.texts.find((t) => t.text === 'Account summary')?.otherTexts, ['Account Summary']);
  const home = kase('home', [{ verb: 'app.see', value: 'Account Summary' }]);
  const card = kase('card', [{ verb: 'app.see', value: 'Account summary' }]);
  const impact = withTextCases(impactOf([], coverageOf([home, card], ['Card', 'Home'])), [home, card], narrowed.texts);
  assert.deepEqual(
    impact.cases.map((c) => c.id),
    ['card'],
  );
});

test("a case naming another key's longer text, which holds the changed one, is not counted for it", async () => {
  const strings = (title: string) =>
    `export const strings = {\n  pay: { title: '${title}' },\n  loan: { sent: 'Payment sent. The loan is updated soon.' },\n};\n`;
  const app = graph(
    { 'src/strings.ts': [], 'src/Pay.tsx': ['src/strings.ts'], 'src/Loan.tsx': ['src/strings.ts'] },
    { Pay: 'src/Pay.tsx', Loan: 'src/Loan.tsx' },
  );
  const screens = { 'src/Pay.tsx': '<Text>{strings.pay.title}</Text>', 'src/Loan.tsx': '<Text>{strings.loan.sent}</Text>' };
  const narrowed = await narrowStringTables(
    ['src/strings.ts'],
    app,
    reading({ ...screens, 'src/strings.ts': strings('Payment sent') }, { 'src/strings.ts': strings('Money sent') }),
  );
  const pay = kase('pay', [{ verb: 'app.see', value: 'Money sent' }]);
  const loan = kase('loan', [{ verb: 'app.see', value: 'Payment sent. The loan is updated soon.' }]);
  assert.deepEqual(
    casesNamingText([pay, loan], narrowed.texts).map((c) => c.case.id),
    ['pay'],
  );
});
