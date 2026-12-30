import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Project, SyntaxKind } from 'ts-morph';

import { collectNavigationEdges } from '../extract.js';
import { conditionsOf, disabledWhen, type Names } from '../gates.js';

const file = (code: string) => new Project({ useInMemoryFileSystem: true }).createSourceFile('Screen.tsx', code);

const control = (code: string) => {
  const attribute = file(code)
    .getDescendantsOfKind(SyntaxKind.JsxAttribute)
    .find((a) => a.getNameNode().getText() === 'testID')!;
  const names: Names = {};
  return { disabled: disabledWhen(attribute, names), shown: conditionsOf(attribute, 'jsx', names), names };
};

test('a control says what disables it, and what the names in that are', () => {
  const read = control(`
    const Terms = () => {
      const [accepted, setAccepted] = useState(false)
      const allRead = useMemo(() => items.every((i) => i.read), [items])
      return <Button testID="go" disabled={!accepted || !allRead} />
    }
    const Other = () => { const allRead = 'of another component'; return null }
  `);
  assert.equal(read.disabled, '!accepted || !allRead');
  assert.deepEqual(read.names, { accepted: 'useState(false)', allRead: 'items.every((i) => i.read)' });
});

test('a control says the states it is rendered in, and nothing when it always is', () => {
  const read = control('const A = () => <View>{loading ? <Spinner /> : user.ready && <Button testID="go" />}</View>');
  assert.deepEqual(read.shown, ['user.ready', '!loading']);
  assert.equal(read.disabled, undefined);
  assert.deepEqual(control('const A = () => <Button testID="go" disabled={false} />'), { disabled: undefined, shown: [], names: {} });
});

test('a navigation says the branch it sits in and the returns above it', () => {
  const [edge] = collectNavigationEdges(
    file(`
    const Home = () => {
      const pending = order?.status === 'pending'
      const open = () => {
        if (!order) return
        if (pending) navigation.navigate('Order.Pending')
      }
      return <Button testID="order" onPress={open} />
    }
  `),
  );
  assert.deepEqual(edge?.when, ['pending', 'order']);
  assert.deepEqual(edge?.names, { pending: "order?.status === 'pending'" });
  assert.deepEqual(edge?.via, { kind: 'testId', testId: 'order' });
});
