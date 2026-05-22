import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';

const PARSER_VERSION = '1.0.0';

const STEP_METHOD_MAP = new Map([
  ['goto', 'goto'],
  ['click', 'click'],
  ['fill', 'fill'],
  ['press', 'press'],
  ['selectOption', 'select'],
  ['check', 'check'],
  ['uncheck', 'uncheck'],
]);

const MATCHER_MAP = new Map([
  ['toHaveURL', 'toHaveURL'],
  ['toContainURL', 'toContainURL'],
  ['toBeVisible', 'toBeVisible'],
  ['toBeHidden', 'toBeHidden'],
  ['toHaveText', 'toHaveText'],
  ['toContainText', 'toContainText'],
  ['toHaveValue', 'toHaveValue'],
  ['toHaveAttribute', 'toHaveAttribute'],
]);

const LOCATOR_METHODS = new Set([
  'locator',
  'getByRole',
  'getByLabel',
  'getByPlaceholder',
  'getByText',
  'getByTestId',
]);

export function parseCodegenActionSequence({
  sourceCode,
  codegenCommand = 'npx playwright codegen',
  baseURL = null,
  browserName = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  if (typeof sourceCode !== 'string' || sourceCode.trim() === '') {
    throw new Error('sourceCode must be a non-empty string');
  }

  const ast = parse(sourceCode, {
    sourceType: 'unambiguous',
    errorRecovery: false,
    plugins: ['typescript', 'jsx'],
  });

  const actions = [];
  const unsupportedStatements = [];

  walk(ast.program, (node, parent) => {
    if (node.type !== 'CallExpression') return;
    const action = extractAction(node, sourceCode);
    if (action) {
      actions.push({
        actionId: `act-${String(actions.length + 1).padStart(3, '0')}`,
        order: actions.length,
        ...action,
      });
      return;
    }

    if (parent?.type === 'AwaitExpression' && isPageOrExpectCall(node)) {
      unsupportedStatements.push({
        source: sourceFor(node, sourceCode),
        sourceLocation: sourceLocation(node),
      });
    }
  });

  return {
    schemaVersion: '1.0',
    artifactType: 'codegen-action-sequence',
    sequenceId: `codegen-${hashSource(sourceCode).slice(0, 12)}`,
    source: {
      codegenCommand,
      generatedAt,
      baseURL,
      browserName,
      sourceCodeHash: hashSource(sourceCode),
      parserVersion: PARSER_VERSION,
    },
    actions,
    extraction: {
      confidence: actions.length > 0 ? 1 : 0,
      warnings: unsupportedStatements.length > 0
        ? ['Some awaited Playwright calls were not mapped to QA actions.']
        : [],
      unsupportedStatements,
    },
  };
}

function extractAction(call, sourceCode) {
  const method = memberPropertyName(call.callee);
  if (!method) return null;

  if (MATCHER_MAP.has(method)) return extractAssertionAction(call, method, sourceCode);
  if (!STEP_METHOD_MAP.has(method)) return null;
  return extractStepAction(call, method, sourceCode);
}

function extractStepAction(call, method, sourceCode) {
  const mappedStepType = STEP_METHOD_MAP.get(method);
  const receiver = call.callee.object;
  const directPage = isIdentifier(receiver, 'page');
  const pageKeyboard = isPageKeyboard(receiver);

  if (method === 'goto') {
    if (!directPage) return null;
    return compactObject({
      api: 'page.goto',
      mappedStepType,
      sourceLocation: sourceLocation(call),
      url: literalValue(call.arguments[0], sourceCode),
      extractionConfidence: 1,
    });
  }

  const selector = directPage && method !== 'press'
    ? selectorFromPageArgument(call.arguments[0], sourceCode)
    : extractLocator(receiver, sourceCode);

  if (!selector && !pageKeyboard) return null;

  return compactObject({
    api: buildApiName(selector, directPage, pageKeyboard, method),
    mappedStepType,
    sourceLocation: sourceLocation(call),
    selector,
    input: buildInput(method, call, directPage, pageKeyboard, sourceCode),
    extractionConfidence: selector || pageKeyboard ? 1 : 0.6,
  });
}

function extractAssertionAction(call, method, sourceCode) {
  const expectCall = call.callee.object;
  if (expectCall?.type !== 'CallExpression' || !isIdentifier(expectCall.callee, 'expect')) return null;

  const target = expectCall.arguments[0] ?? null;
  const selector = extractLocator(target, sourceCode);
  const matcher = MATCHER_MAP.get(method);
  const assertion = compactObject({
    matcher,
    value: literalValue(call.arguments[0], sourceCode),
    attribute: matcher === 'toHaveAttribute' ? literalValue(call.arguments[0], sourceCode) : undefined,
  });
  if (matcher === 'toHaveAttribute') assertion.value = literalValue(call.arguments[1], sourceCode);

  return compactObject({
    api: `expect.${method}`,
    mappedStepType: 'expect',
    sourceLocation: sourceLocation(call),
    selector,
    assertion,
    extractionConfidence: selector || isIdentifier(target, 'page') ? 1 : 0.75,
  });
}

function buildInput(method, call, directPage, pageKeyboard, sourceCode) {
  if (method === 'click' || method === 'check' || method === 'uncheck') return undefined;

  if (method === 'press') {
    const keyArg = pageKeyboard ? call.arguments[0] : directPage ? call.arguments[1] : call.arguments[0];
    return compactObject({ value: literalValue(keyArg, sourceCode) });
  }

  const valueArg = directPage ? call.arguments[1] : call.arguments[0];
  return compactObject({ value: literalValue(valueArg, sourceCode) });
}

function buildApiName(selector, directPage, pageKeyboard, method) {
  if (pageKeyboard) return `page.keyboard.${method}`;
  if (directPage) return `page.${method}`;
  const locatorMethod = selector?.locatorChain?.at(-1)?.method ?? 'locator';
  return `${locatorMethod}.${method}`;
}

function extractLocator(node, sourceCode) {
  if (!node || node.type !== 'CallExpression') return null;
  const method = memberPropertyName(node.callee);
  if (!method) return null;

  const parentLocator = extractLocator(node.callee.object, sourceCode);
  const startsFromPage = isIdentifier(node.callee.object, 'page') || Boolean(parentLocator);
  if (!startsFromPage) return null;

  if (!LOCATOR_METHODS.has(method)) {
    if (!parentLocator) return null;
    return {
      ...parentLocator,
      raw: sourceFor(node, sourceCode),
      locatorChain: [
        ...(parentLocator.locatorChain ?? []),
        { method, args: node.arguments.map(arg => literalValue(arg, sourceCode)) },
      ],
    };
  }

  const current = selectorFromLocatorMethod(method, node.arguments, sourceCode);
  return compactObject({
    ...current,
    raw: sourceFor(node, sourceCode),
    locatorChain: [
      ...(parentLocator?.locatorChain ?? []),
      { method, args: node.arguments.map(arg => literalValue(arg, sourceCode)) },
    ],
  });
}

function selectorFromLocatorMethod(method, args, sourceCode) {
  const first = literalValue(args[0], sourceCode);
  if (method === 'locator') return { strategy: 'css', value: stringify(first) };
  if (method === 'getByLabel') return { strategy: 'label', value: stringify(first) };
  if (method === 'getByPlaceholder') return { strategy: 'placeholder', value: stringify(first) };
  if (method === 'getByText') return { strategy: 'text', value: stringify(first) };
  if (method === 'getByTestId') return { strategy: 'testId', value: stringify(first) };
  if (method === 'getByRole') {
    const options = literalValue(args[1], sourceCode);
    return compactObject({
      strategy: 'role',
      role: stringify(first),
      name: typeof options?.name === 'string' ? options.name : undefined,
      value: stringify(first),
    });
  }
  return { strategy: method, value: stringify(first) };
}

function selectorFromPageArgument(arg, sourceCode) {
  const value = literalValue(arg, sourceCode);
  if (value == null) return null;
  return {
    raw: sourceFor(arg, sourceCode),
    strategy: 'css',
    value: stringify(value),
    locatorChain: [{ method: 'pageSelector', args: [value] }],
  };
}

function literalValue(node, sourceCode) {
  if (!node) return undefined;
  switch (node.type) {
    case 'StringLiteral':
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return node.value;
    case 'NullLiteral':
      return null;
    case 'TemplateLiteral':
      if (node.expressions.length === 0) return node.quasis.map(q => q.value.cooked ?? q.value.raw).join('');
      return sourceFor(node, sourceCode);
    case 'RegExpLiteral':
      return `/${node.pattern}/${node.flags ?? ''}`;
    case 'ObjectExpression':
      return Object.fromEntries(node.properties
        .filter(prop => prop.type === 'ObjectProperty')
        .map(prop => [propertyKey(prop.key, sourceCode), literalValue(prop.value, sourceCode)]));
    case 'ArrayExpression':
      return node.elements.map(el => literalValue(el, sourceCode));
    case 'UnaryExpression': {
      const value = literalValue(node.argument, sourceCode);
      if (node.operator === '-' && typeof value === 'number') return -value;
      return sourceFor(node, sourceCode);
    }
    default:
      return sourceFor(node, sourceCode);
  }
}

function propertyKey(node, sourceCode) {
  if (!node) return '';
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'StringLiteral' || node.type === 'NumericLiteral') return String(node.value);
  return sourceFor(node, sourceCode);
}

function memberPropertyName(node) {
  if (node?.type !== 'MemberExpression' && node?.type !== 'OptionalMemberExpression') return null;
  const prop = node.property;
  if (prop?.type === 'Identifier') return prop.name;
  if (prop?.type === 'StringLiteral') return prop.value;
  return null;
}

function isIdentifier(node, name) {
  return node?.type === 'Identifier' && node.name === name;
}

function isPageKeyboard(node) {
  return node?.type === 'MemberExpression'
    && isIdentifier(node.object, 'page')
    && memberPropertyName(node) === 'keyboard';
}

function isPageOrExpectCall(node) {
  const source = memberRootName(node.callee);
  return source === 'page' || source === 'expect';
}

function memberRootName(node) {
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'CallExpression') return memberRootName(node.callee);
  if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') return memberRootName(node.object);
  return null;
}

function sourceLocation(node) {
  return node?.loc?.start ? { line: node.loc.start.line, column: node.loc.start.column } : undefined;
}

function sourceFor(node, sourceCode) {
  if (node?.start == null || node?.end == null) return '';
  return sourceCode.slice(node.start, node.end);
}

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit, node);
    } else if (value && typeof value.type === 'string') {
      walk(value, visit, node);
    }
  }
}

function hashSource(value) {
  return createHash('sha256').update(value).digest('hex');
}

function stringify(value) {
  if (value == null) return undefined;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function compactObject(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));
}
