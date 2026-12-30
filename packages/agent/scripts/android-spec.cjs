// Writes the Java spec React Native's codegen makes for NativeLynkeus.ts (NativeLynkeusSpec), as an app build would,
// so the Kotlin module can be compiled without one: scripts/check-android.sh.
const path = require('node:path');
// The codegen react-native itself depends on, the one an app build of this react-native runs.
const codegen = path.dirname(require.resolve('@react-native/codegen/package.json', { paths: [path.dirname(require.resolve('react-native/package.json'))] }));
const { TypeScriptParser } = require(path.join(codegen, 'lib/parsers/typescript/parser'));
const RNCodegen = require(path.join(codegen, 'lib/generators/RNCodegen'));

const out = process.argv[2];
if (!out) throw new Error('usage: android-spec.cjs <output dir>');
const schema = new TypeScriptParser().parseFile(path.join(__dirname, '..', 'src', 'NativeLynkeus.ts'));
const ok = RNCodegen.generate(
  { libraryName: 'LynkeusSpec', schema, outputDirectory: out, packageName: 'com.lynkeus', assumeNonnull: false },
  { generators: ['modulesAndroid'] },
);
if (!ok) throw new Error('codegen wrote nothing');
