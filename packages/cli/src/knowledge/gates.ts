import { Node, SyntaxKind } from 'ts-morph';

/**
 * What has to hold for a control to work or a navigation to happen, quoted from source: what an agent otherwise opens
 * the file to read. A hint, not a proof: a condition set in another file (a prop, a hook's answer) stays a name.
 */

const EXPRESSION_MAX = 140;
const CONDITIONS_MAX = 3;

const squeezed = (node: Node): string => {
  const text = node.getText().replace(/\s+/g, ' ');
  return text.length > EXPRESSION_MAX ? `${text.slice(0, EXPRESSION_MAX - 1)}…` : text;
};

const negated = (node: Node): string => {
  const text = squeezed(node);
  if (Node.isPrefixUnaryExpression(node) && text.startsWith('!')) return text.slice(1);
  return /^[\w.?]+$/.test(text) ? `!${text}` : `!(${text})`;
};

const isFunction = (node: Node): boolean => Node.isFunctionDeclaration(node) || Node.isArrowFunction(node) || Node.isFunctionExpression(node);

const leaves = (statement: Node): boolean => {
  const last = Node.isBlock(statement) ? statement.getStatements().at(-1) : statement;
  return !!last && (Node.isReturnStatement(last) || Node.isThrowStatement(last));
};

/** `useMemo(() => x, [x])` and `useMemo(() => { return x }, …)` say what `x` says. */
const computed = (node: Node): Node => {
  if (!Node.isCallExpression(node) || !/(^|\.)useMemo$/.test(node.getExpression().getText())) return node;
  const made = node.getArguments()[0];
  if (!made || !Node.isArrowFunction(made)) return node;
  const body = made.getBody();
  if (!Node.isBlock(body)) return body;
  const [only, more] = body.getStatements();
  return !more && Node.isReturnStatement(only) ? (only.getExpression() ?? node) : node;
};

/** What the names of a condition are: `{ allChecked: 'items.every((i) => i.checked)' }`. */
export type Names = Record<string, string>;

/** The names an expression reads that the same file defines from something else, added to `names` with what they are. */
const define = (expression: Node, names: Names): void => {
  const read = new Set(
    [expression, ...expression.getDescendants()]
      .filter(Node.isIdentifier)
      .filter((id) => !(Node.isPropertyAccessExpression(id.getParent()) && id.getParentOrThrow().getLastChild() === id))
      .map((id) => id.getText()),
  );
  // Another function of the file may hold a variable of the same name.
  const inScope = (declaration: Node): boolean => {
    const holder = declaration.getFirstAncestor(isFunction);
    return !holder || (holder.getStart() <= expression.getStart() && expression.getEnd() <= holder.getEnd());
  };
  for (const declaration of expression.getSourceFile().getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const made = declaration.getInitializer();
    const named = declaration.getNameNode();
    if (!made || !inScope(declaration)) continue;
    if (Node.isIdentifier(named)) {
      if (read.has(named.getText()) && !isFunction(made)) names[named.getText()] = squeezed(computed(made));
    } else if (Node.isArrayBindingPattern(named)) {
      // `const [accepted, setAccepted] = useState(false)`: what it starts as is what a case has to change.
      const first = named.getElements()[0];
      const name = first && Node.isBindingElement(first) ? first.getName() : undefined;
      if (name && read.has(name)) names[name] = squeezed(made);
    }
  }
};

/** The expression an element's `disabled` holds, when it is one: the control answers no press while it is true. */
export const disabledWhen = (attribute: Node, names: Names): string | undefined => {
  const element = attribute.getFirstAncestor((a) => Node.isJsxSelfClosingElement(a) || Node.isJsxOpeningElement(a));
  if (!element || !(Node.isJsxSelfClosingElement(element) || Node.isJsxOpeningElement(element))) return undefined;
  for (const attr of element.getAttributes()) {
    if (!Node.isJsxAttribute(attr) || attr.getNameNode().getText() !== 'disabled') continue;
    const held = attr.getInitializer();
    const expression = Node.isJsxExpression(held) ? held.getExpression() : undefined;
    if (!expression || Node.isFalseLiteral(expression)) return undefined;
    define(expression, names);
    return squeezed(expression);
  }
  return undefined;
};

/**
 * The conditions around `node`, nearest first: the branch it sits in, and the `if (…) return` above it. Read up to the
 * named function that holds it, or, for a control (`within: 'jsx'`), up to what renders it.
 */
export const conditionsOf = (node: Node, within: 'function' | 'jsx', names: Names): string[] => {
  const found: string[] = [];
  const add = (condition: Node, holds: boolean) => {
    define(condition, names);
    found.push(holds ? squeezed(condition) : negated(condition));
  };
  let child = node;
  for (const at of node.getAncestors()) {
    if (found.length >= CONDITIONS_MAX) break;
    if (within === 'jsx' && isFunction(at)) break;
    if (Node.isBinaryExpression(at) && at.getRight() === child) {
      const op = at.getOperatorToken().getKind();
      if (op === SyntaxKind.AmpersandAmpersandToken) add(at.getLeft(), true);
      else if (op === SyntaxKind.BarBarToken) add(at.getLeft(), false);
    } else if (Node.isConditionalExpression(at) && at.getCondition() !== child) add(at.getCondition(), at.getWhenTrue() === child);
    else if (Node.isIfStatement(at) && at.getExpression() !== child) add(at.getExpression(), at.getThenStatement() === child);
    else if (Node.isCaseClause(at)) {
      const over = at.getFirstAncestorByKind(SyntaxKind.SwitchStatement);
      if (over) found.push(`${squeezed(over.getExpression())} === ${squeezed(at.getExpression())}`);
    } else if (Node.isBlock(at)) {
      const above = at.getStatements().filter((s) => s.getEnd() <= child.getStart());
      for (const s of above.reverse())
        if (found.length < CONDITIONS_MAX && Node.isIfStatement(s) && leaves(s.getThenStatement())) add(s.getExpression(), false);
      if (Node.isFunctionDeclaration(at.getParent())) break;
    } else if (Node.isVariableDeclaration(at)) break;
    child = at;
  }
  return found;
};
