import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Project } from 'ts-morph';

import { collectImports, collectNavigationEdges, screenDeclarations } from '../extract.js';

const file = (code: string) => new Project({ useInMemoryFileSystem: true }).createSourceFile('Nav.tsx', code);

test('JSX screens are found', () => {
  const decls = screenDeclarations(
    file(`
    const Nav = () => <Stack.Navigator><Stack.Screen name="A.Main" component={AMain} /></Stack.Navigator>
  `),
  );
  assert.deepEqual(decls, [{ route: 'A.Main', component: 'AMain', declaredBy: 'Nav' }]);
});

test('static-config screens are found, with quoted and bare keys', () => {
  const decls = screenDeclarations(
    file(`
    const Tabs = createTabs({ screens: {
      'Settings.Notifications': { screen: SettingsNotifications, options: { lazy: false } },
      Settings: { screen: SettingsMain },
    } })
  `),
  );
  assert.deepEqual(decls, [
    { route: 'Settings.Notifications', component: 'SettingsNotifications', declaredBy: 'Tabs', byNavigator: true },
    { route: 'Settings', component: 'SettingsMain', declaredBy: 'Tabs', byNavigator: true },
  ]);
});

test('a static entry whose screen is a nested navigator call is not a screen', () => {
  const decls = screenDeclarations(
    file(`
    const Root = createStack({ screens: { 'Root.Tabs': { screen: buildRootTabs({ hideFirst: false }) } } })
  `),
  );
  assert.deepEqual(decls, []);
});

test('an object with a screen key inside a spread still counts', () => {
  const decls = screenDeclarations(
    file(`
    const tabs = { ...(hide ? {} : { 'Settings.Main': { screen: SettingsMain } }) }
  `),
  );
  assert.deepEqual(decls, [{ route: 'Settings.Main', component: 'SettingsMain', declaredBy: 'tabs' }]);
});

test('navigate params that name a screen are not declarations', () => {
  const decls = screenDeclarations(
    file(`
    navigation.navigate('Root.Tabs', { screen: 'Settings.Main', params: { screen: 'Settings.Main' } })
    const target = { name: 'Root.Tabs', params: { screen: 'Settings.Main' } }
  `),
  );
  assert.deepEqual(decls, []);
});

const app = (files: Record<string, string>) => {
  const project = new Project({ useInMemoryFileSystem: true });
  for (const [name, code] of Object.entries(files)) project.createSourceFile(`/app/${name}`, code);
  return (name: string) => collectImports(project.getSourceFileOrThrow(`/app/${name}`), '/app');
};

test('a name imported through a barrel points at the file that defines it', () => {
  const imports = app({
    'hooks/useThing.ts': 'const useThing = () => 1\nexport { useThing }',
    'hooks/useOther.ts': 'export const useOther = () => 2',
    'hooks/index.ts': "export * from './useThing'\nexport { useOther as useRenamed } from './useOther'",
    'Screen.tsx': "import { useThing } from './hooks'",
    'Other.tsx': "import { useRenamed } from './hooks'",
  });
  assert.deepEqual(imports('Screen.tsx'), { imports: ['hooks/useThing.ts'], barrels: ['hooks/index.ts'] });
  assert.deepEqual(imports('Other.tsx'), { imports: ['hooks/useOther.ts'], barrels: ['hooks/index.ts'] });
});

test('what cannot be traced to one file stays on the module it was imported from', () => {
  const imports = app({
    'hooks/useThing.ts': 'export const useThing = () => 1',
    'hooks/index.ts': "export * from './useThing'\nexport const here = 1",
    'Whole.tsx': "import * as hooks from './hooks'",
    'Local.tsx': "import { here, missing } from './hooks'",
  });
  assert.deepEqual(imports('Whole.tsx'), { imports: ['hooks/index.ts'], barrels: [] });
  assert.deepEqual(imports('Local.tsx'), { imports: ['hooks/index.ts'], barrels: [] });
});

test('navigators are found by what they declare, in any folder, and tests are left out', async () => {
  const { extractScreenGraph } = await import('../extract.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-extract-'));
  const write = (file: string, code: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), code);
  };
  write('tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'react-jsx', strict: false }, include: ['src'] }));
  write(
    'src/navigators/AppNavigator.tsx',
    `import { LoginScreen } from '../screens/LoginScreen'\nconst Stack = createNativeStackNavigator()\nexport const AppNavigator = () => <Stack.Navigator><Stack.Screen name="Login" component={LoginScreen} /></Stack.Navigator>\n`,
  );
  write('src/screens/LoginScreen.tsx', `export const LoginScreen = () => <Text testID="login-heading">Log in</Text>\n`);
  write('src/navigators/__tests__/AppNavigator.test.tsx', `const T = () => <Stack.Screen name="Fake" component={Fake} />\n`);
  const graph = extractScreenGraph({ root });
  assert.deepEqual(Object.keys(graph.screens), ['Login']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a navigation in a named function handler is traced to the control that calls it', () => {
  const source = new Project({ useInMemoryFileSystem: true }).createSourceFile(
    'Welcome.tsx',
    `export function Welcome({ navigation }) {
      function goAbout() { navigation.navigate('About') }
      return <Button testID="about-button" onPress={goAbout} />
    }`,
  );
  assert.deepEqual(
    collectNavigationEdges(source).map((e) => [e.to, e.via, e.linkage]),
    [['About', { kind: 'testId', testId: 'about-button' }, 'handler']],
  );
});

test('a method the app added to the navigation object goes to the route it is given; one that goes nowhere does not', () => {
  const edges = collectNavigationEdges(
    file(`export const Pay = ({ navigation }) => {
      const send = () => navigation.resetTo('Pay.Sent', { id: 1 })
      navigation.popTo('Home')
      navigation.preload('Card.Main')
      navigation.addListener('focus', load)
      navigation.getParent('Tabs')
      navigation.setOptions({ title: 'Pay' })
      navigation.track('opened')
      return <Button testID="send-button" onPress={send} />
    }`),
  );
  assert.deepEqual(
    edges.map((e) => [e.to, e.via.kind]),
    [
      ['Pay.Sent', 'testId'],
      ['Home', 'unknown'],
    ],
  );
});

test('a tab navigator in the root navigator’s own file is the parent of its screens, and only of those', async () => {
  const { extractScreenGraph } = await import('../extract.js');
  const { routeChain, nestedNavigate } = await import('../nesting.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-extract-tabs-'));
  const write = (file: string, code: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), code);
  };
  write('tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'react-jsx', strict: false }, include: ['src'] }));
  for (const name of ['Books', 'Settings', 'Welcome', 'About'])
    write(`src/screens/${name}Screen.tsx`, `export function ${name}Screen() { return <Text>${name}</Text> }\n`);
  // An app with its tabs and the stack that binds them under Library, in one file.
  write(
    'src/navigation/RootNavigator.tsx',
    `import { BooksScreen } from '../screens/BooksScreen'
import { SettingsScreen } from '../screens/SettingsScreen'
import { WelcomeScreen } from '../screens/WelcomeScreen'
import { AboutScreen } from '../screens/AboutScreen'
const Stack = createNativeStackNavigator()
const Tab = createBottomTabNavigator()
function LibraryTabs() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="Books" component={BooksScreen} options={{ tabBarButtonTestID: 'tab-books' }} />
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  )
}
export function RootNavigator() {
  const { email } = useAuth()
  return (
    <Stack.Navigator>
      {email === null ? null : (
        <>
          <Stack.Screen name="Welcome" component={WelcomeScreen} />
          <Stack.Screen name="Library" component={LibraryTabs} />
          <Stack.Screen name="About" component={AboutScreen} />
        </>
      )}
    </Stack.Navigator>
  )
}
`,
  );
  const graph = extractScreenGraph({ root });
  assert.equal(graph.screens.Books?.declaredBy, 'LibraryTabs');
  assert.deepEqual(routeChain('Books', { graph }), ['Library', 'Books']);
  assert.deepEqual(routeChain('Settings', { graph }), ['Library', 'Settings']);
  assert.deepEqual(routeChain('About', { graph }), ['About']);
  assert.deepEqual(routeChain('Library', { graph }), ['Library']);
  // What smoke and nav send: React Navigation's own nested navigate.
  assert.deepEqual(nestedNavigate(routeChain('Books', { graph })!), { name: 'Library', params: { screen: 'Books' } });
});

test('Expo Router routes are read from the folder the app hands ExpoRoot, named as its layouts name them', async () => {
  const { extractScreenGraph } = await import('../extract.js');
  const { routeChain } = await import('../nesting.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lynkeus-expo-router-'));
  const write = (file: string, code: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), code);
  };
  write('package.json', JSON.stringify({ name: 'mm', dependencies: { 'expo-router': '6.0.0', 'react-native': '0.83.9' } }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: { jsx: 'react-jsx', strict: false }, include: ['app', 'share_extension', 'index.tsx'] }));
  // An RN CLI app's shape: routes under app/routes, mounted by index.tsx; a share extension declares a navigator of its own.
  write('index.tsx', "export function App() {\n  const ctx = require.context('./app/routes');\n  return <ExpoRoot context={ctx}/>;\n}\n");
  write('app/routes/_layout.tsx', '<Stack><Stack.Screen name="(authenticated)" /><Stack.Screen name="(unauthenticated)" /></Stack>\n');
  write('app/routes/index.tsx', 'export default function Index() { return null }\n');
  write('app/routes/+native-intent.ts', 'export const redirectSystemPath = () => null\n');
  write('app/routes/(unauthenticated)/_layout.tsx', '<Stack />\n');
  write('app/routes/(unauthenticated)/welcome.tsx', 'export default () => <TextInput testID="welcome.email.input" />\n');
  write('app/routes/(unauthenticated)/login.tsx', 'export default () => null\n');
  write('app/routes/(authenticated)/_layout.tsx', '<Stack />\n');
  write('app/routes/(authenticated)/(home)/_layout.tsx', '<Tabs />\n');
  write('app/routes/(authenticated)/(home)/inbox.tsx', 'export default () => null\n');
  write('app/routes/(authenticated)/(home)/index.tsx', 'export default () => null\n');
  write('app/routes/(authenticated)/(home)/inbox.test.tsx', 'test("x", () => {})\n');
  write('share_extension/index.tsx', '<Stack.Navigator><Stack.Screen name="Share" component={ShareScreen} /></Stack.Navigator>\n');
  const graph = extractScreenGraph({ root });
  assert.deepEqual(Object.keys(graph.screens).sort(), ['(authenticated)', '(home)', '(unauthenticated)', 'Share', 'inbox', 'index', 'login', 'welcome']);
  assert.equal(graph.screens.welcome?.file, 'app/routes/(unauthenticated)/welcome.tsx');
  assert.deepEqual(routeChain('inbox', { graph }), ['(authenticated)', '(home)', 'inbox']);
  assert.deepEqual(routeChain('index', { graph }), ['index']);
  assert.equal(graph.screens.index?.file, 'app/routes/index.tsx');
  assert.ok(!graph.warnings.some((w) => w.includes('(authenticated)" has no resolvable component')), graph.warnings.join('\n'));
});

test('a route in the stack of a tab of an object-built navigator names that tab, and its navigator variable', () => {
  const decls = screenDeclarations(
    file(`
    const ShopTabs = createAppTabs({
      tabsName: 'Shop.Tabs',
      tabs: {
        'Shop.Orders': { titleKey: 'tabs.orders', stack: { 'Orders.Main': { screen: OrdersMain }, 'Orders.Detail': OrdersDetail } },
        'Shop.Cart': { screen: CartMain },
      },
    })
    const Root = createStack({ groups: { SignedIn: { screens: { Home: { screen: HomeMain } } } } })
  `),
  );
  assert.deepEqual(decls, [
    { route: 'Orders.Main', component: 'OrdersMain', declaredBy: 'ShopTabs', nestedIn: ['Shop.Orders'], byNavigator: true },
    { route: 'Orders.Detail', component: 'OrdersDetail', declaredBy: 'ShopTabs', nestedIn: ['Shop.Orders'], byNavigator: true },
    { route: 'Shop.Cart', component: 'CartMain', declaredBy: 'ShopTabs', byNavigator: true },
    { route: 'Home', component: 'HomeMain', declaredBy: 'Root' },
  ]);
});

test("React Navigation's short form declares a route: its key and its component, or a component by its own name", () => {
  const decls = screenDeclarations(
    file(`
    const Root = createNativeStackNavigator({
      initialRouteName: 'Home',
      screenOptions: { header: AppHeader },
      screens: { Home: HomeScreen, Profile: { screen: ProfileScreen, options: { header: ProfileHeader } }, SettingsScreen },
    })
    const linking = { config: { screens: { Home: 'home' } } }
    const theme = makeTheme({ icon: Icon, colors: Colors })
  `),
  );
  assert.deepEqual(
    decls.map((d) => [d.route, d.component]),
    [
      ['Home', 'HomeScreen'],
      ['Profile', 'ProfileScreen'],
      ['SettingsScreen', 'SettingsScreen'],
    ],
  );
});

test('a JSX screen declared under a condition says which', () => {
  const decls = screenDeclarations(
    file(`
    const Root = () => (
      <Stack.Navigator>
        <Stack.Screen name="Home" component={Home} />
        {isTester && <Stack.Screen name="Labs" component={Labs} />}
        {signedIn ? <Stack.Screen name="Account" component={Account} /> : <Stack.Screen name="Login" component={Login} />}
      </Stack.Navigator>
    )
  `),
  );
  assert.deepEqual(
    decls.map((d) => [d.route, d.when]),
    [
      ['Home', undefined],
      ['Labs', '`isTester` (Nav.tsx:5)'],
      ['Account', '`signedIn` (Nav.tsx:6)'],
      ['Login', '`!signedIn` (Nav.tsx:6)'],
    ],
  );
});
