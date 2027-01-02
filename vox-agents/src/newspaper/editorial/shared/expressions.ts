/** Compile each catalogue once and run its expressions in a shared V8 context. */
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { constants, createContext, Script, type Context } from 'node:vm';
import { parse } from 'acorn';
import { errorMessage } from '../../../utils/errors.js';
import type { NewspaperSourceReference } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { factGuestSource } from '../facts/guest.js';
import { factModelWrap, type NewspaperFactModel } from '../facts/index.js';

type FactValue = null | boolean | number | string | readonly FactValue[] | ExpressionBindings;
/** Plain data or trusted subject references supplied to an expression. */
export interface ExpressionBindings {
  readonly [name: string]: FactValue | undefined;
}

export const editorialShortcutSubjects = ['city', 'player', 'event', 'pair', 'incident', 'monopoly'] as const;
export type EditorialShortcutDefinitions = Readonly<Partial<Record<
  typeof editorialShortcutSubjects[number], Readonly<Record<string, string>>
>>>;

type FactDefinitions = { shortcuts?: EditorialShortcutDefinitions; stakes?: EditorialShortcutDefinitions };

export interface EditorialExpression {
  rule: string;
  field: string;
  source: string;
}

export interface ExpressionBatch {
  globals?: ExpressionBindings;
  /** Scaled catalogue bindings shared by rules and shortcuts. */
  constants?: ExpressionBindings;
  /** One permission-filtered fact model, shared across trigger windows in this check. */
  facts?: NewspaperFactModel;
  groups: readonly {
    /** Exclusive lower bound of this group, defaulting to the reporting boundary. */
    windowFromTurn?: number;
    /** Zero-based indices in the list supplied at compile time. */
    expressions: readonly number[];
    /** Local bindings, which can override check globals. */
    subjects: readonly ExpressionBindings[];
    /** Optional ordered script: stop on a falsy guard or an error, and bind successful results by name. */
    ordered?: {
      guardCount: number;
      bind?: Readonly<Record<number, string>>;
      /** Limit how many steps may be evaluated for each subject. */
      limits?: readonly number[];
      /** Steps whose result must be a finite number. */
      numeric?: readonly number[];
      /** Independent rating steps whose errors do not stop later steps. */
      optional?: readonly number[];
    };
  }[];
}

type ExpressionValue = undefined | null | boolean | number | string;
export type ExpressionResult =
  ({ value: ExpressionValue } | { error: EditorialExpression & { message: string; unreached?: true; hidden?: string } }) &
  { sources?: NewspaperSourceReference[] };

export interface ExpressionRunner {
  /** Evaluate results in group, subject and expression order. */
  evaluate(batch: ExpressionBatch): Promise<ExpressionResult[][][]>;
}

type RawResult = { value?: ExpressionValue; error?: string; unreached?: true; hidden?: string; sources?: NewspaperSourceReference[] };
type GuestCatalogue = object;
type GuestRuntime = object;

interface GuestBatch {
  catalogue: GuestCatalogue;
  groups: ExpressionBatch['groups'] | string;
  globalsJson?: string;
  constantsJson?: string;
  model?: NewspaperFactModel;
  wrap?: ReturnType<typeof factModelWrap>;
  runtime?: GuestRuntime;
}

interface GuestOutput {
  runtime?: GuestRuntime;
  results: RawResult[][][];
}

interface GuestControl {
  /** Set the next batch without adding it to the global object. */
  setBatch(batch: GuestBatch): void;
  /** Release input and return the slot that was active when the batch failed. */
  clearBatch(): number | undefined;
}

interface CheckRuntimes {
  model: NewspaperFactModel;
  runtimes: Map<ExpressionBatch['constants'], GuestRuntime>;
}

const filename = 'newspaper-expressions.js';
const batchTimeoutMs = 2_000;
let sharedContext: { context: Context; control: GuestControl; trampoline: Script } | undefined;

/** Attach the catalogue location and original source to a compiler or batch failure. */
function expressionError(expression: EditorialExpression, error: unknown): Error {
  return new Error(
    `Rule ${expression.rule}, ${expression.field} (${expression.source}): ${types.isNativeError(error) ? error.message : errorMessage(error)}`
  );
}

/** Ensure the authored text is exactly one expression before placing it in the batch program. */
function validateExpression(expression: EditorialExpression): void {
  try {
    const prefix = '"use strict";\n';
    const wrapped = `${prefix}(\n${expression.source}\n)`;
    const { body } = parse(wrapped, {
      ecmaVersion: 'latest',
      preserveParens: true,
    });
    if (
      body.length !== 2 ||
      body[1].type !== 'ExpressionStatement' ||
      body[1].expression.type !== 'ParenthesizedExpression' ||
      body[1].expression.start !== prefix.length ||
      body[1].expression.end !== wrapped.length
    )
      throw new SyntaxError('Expected one JavaScript expression.');
  } catch (error) {
    throw expressionError(expression, error);
  }
}

const setupSource = `
const { registerCatalogue, runEditorialBatch } = (() => {
  'use strict';
  const isNativeError = globalThis.initializeEditorial({ setBatch, clearBatch });
  delete globalThis.initializeEditorial;

  for (const name of [
    'Date', 'Intl', 'performance', 'queueMicrotask', 'setTimeout', 'clearTimeout',
    'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'WeakRef',
    'FinalizationRegistry', 'Atomics', 'SharedArrayBuffer', 'WebAssembly', 'console', 'eval',
    'Promise',
  ]) delete globalThis[name];
  delete Math.random;
  // V8's legacy regular expression accessors retain state between batches.
  for (const key of ['input', '$_', 'lastMatch', '$&', 'lastParen', '$+', 'leftContext', '$\`',
    'rightContext', "$'", '$1', '$2', '$3', '$4', '$5', '$6', '$7', '$8', '$9']) delete RegExp[key];

  // Recursively freeze only objects created in this context.
  function freeze(value, frozen = new Set()) {
    if (
      value === null || (typeof value !== 'object' && typeof value !== 'function') ||
      frozen.has(value)
    ) return value;
    frozen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      freeze(property.value, frozen);
      freeze(property.get, frozen);
      freeze(property.set, frozen);
    }
    freeze(Object.getPrototypeOf(value), frozen);
    return Object.freeze(value);
  }
  freeze(globalThis);
  // Some shared prototypes are reachable only through instances.
  const arrayIterator = [][Symbol.iterator]();
  for (const iterator of [
    arrayIterator,
    ''[Symbol.iterator](),
    new Map()[Symbol.iterator](),
    new Set()[Symbol.iterator](),
    ''.matchAll(/./g),
    arrayIterator.map(value => value),
    Iterator.from({ next: () => ({ done: true }) }),
  ]) freeze(Object.getPrototypeOf(iterator));
  freeze(function* () {});
  freeze(async function () {});
  freeze(async function* () {});
  // Async functions still use the intrinsic Promise even without a global binding.
  freeze(Object.getPrototypeOf((async () => {})()));

${factGuestSource}

  let pending, activeSlot;

  // Keep a catalogue's functions and definitions together for all its batches.
  function registerCatalogue(expressions, factDefinitions) {
    return { expressions, factDefinitions };
  }

  // Hold batch input in this closure until the timed trampoline consumes it.
  function setBatch(input) {
    activeSlot = undefined;
    pending = input;
  }

  // Release any pending input and report which expression was running at timeout.
  function clearBatch() {
    pending = undefined;
    return activeSlot;
  }

  // Consume the batch before invoking rules, so a rule cannot reenter it.
  function runEditorialBatch() {
    if (!pending) return;
    const input = pending;
    pending = undefined;
    return dispatch(input);
  }

  // Run one expression and keep only scalar values and safe error text.
  function evaluate(expression, bindings) {
    try {
      const value = expression(bindings);
      if (
        value !== undefined && value !== null &&
        typeof value !== 'boolean' && typeof value !== 'string' && !Number.isFinite(value)
      ) return { error: 'Expected a finite number, string, boolean, null, or undefined.' };
      return { value: value === 0 ? 0 : value };
    } catch (error) {
      // The brand check and data descriptor do not call user getters or Proxy traps.
      const message = isNativeError(error)
        ? Object.getOwnPropertyDescriptor(error, 'message')?.value
        : error;
      return { error: typeof message === 'string' ? message : 'Expression threw a value.' };
    }
  }

  // Evaluate the supplied groups, subjects and steps in order.
  function dispatch(input) {
    const { expressions, factDefinitions } = input.catalogue;
    const constants = parseBindings(input.constantsJson);
    const groups = typeof input.groups === 'string' ? freeze(JSON.parse(input.groups)) : input.groups;
    const runtime = input.runtime ?? (input.model && {
      facts: factRuntime(input.model, input.wrap ?? { x: 0, y: 0 }, constants, factDefinitions),
    });
    const facts = runtime?.facts;
    const globals = readGlobals(runtime, input.globalsJson);
    const results = [];
    for (const { expressions: slots, subjects, windowFromTurn, ordered } of groups) {
      const group = [];
      results.push(group);
      if (!slots.length) {
        for (let index = 0; index < subjects.length; index++) group.push([]);
        continue;
      }
      const view = facts?.view(windowFromTurn ?? input.model.previous);
      for (let index = 0; index < subjects.length; index++) {
        const row = [];
        group.push(row);
        let bindings = view
          ? view.bindings(globals, subjects[index])
          : Object.freeze(Object.assign(Object.create(null), globals, subjects[index], constants));
        let stopped = false;
        for (let offset = 0; offset < slots.length; offset++) {
          if (stopped || offset >= (ordered?.limits?.[index] ?? slots.length)) {
            row.push({ error: 'Expression was not reached.', unreached: true });
            continue;
          }
          const slot = slots[offset];
          facts?.reset();
          activeSlot = slot;
          let result = evaluate(expressions[slot], bindings);
          activeSlot = undefined;
          if (facts) result = facts.result(result);
          if (result.error === undefined && ordered?.numeric?.includes(offset) && !Number.isFinite(result.value)) {
            result = { ...result, error: 'Expected a finite number.' };
          }
          row.push(result);
          if (!ordered) continue;
          if (result.error !== undefined) {
            if (!ordered.optional?.includes(offset)) stopped = true;
          } else if (offset < ordered.guardCount && !result.value) {
            stopped = true;
          } else {
            const name = ordered.bind?.[offset];
            if (name !== undefined)
              bindings = Object.freeze(Object.defineProperty(Object.create(bindings), name, { value: result.value }));
          }
        }
      }
    }
    return { runtime, results };
  }

  // Parse data in the guest before freezing it.
  function parseBindings(json) {
    return json === undefined ? undefined : freeze(JSON.parse(json));
  }

  // Reuse the same guest copy when a later batch supplies the same globals.
  function readGlobals(runtime, json) {
    if (json === undefined || !runtime) return parseBindings(json);
    if (runtime.globalsJson !== json) {
      runtime.globals = parseBindings(json);
      runtime.globalsJson = json;
    }
    return runtime.globals;
  }

  return { registerCatalogue: Object.freeze(registerCatalogue), runEditorialBatch: Object.freeze(runEditorialBatch) };
})();
`;

/** Initialize and freeze the context once, returning its private batch controls. */
function editorialContext(): NonNullable<typeof sharedContext> {
  if (sharedContext) return sharedContext;
  const context = createContext(constants.DONT_CONTEXTIFY, {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  });
  let control!: GuestControl;
  // Pass the native error brand check during setup only, outside the recursive freeze.
  context.initializeEditorial = (guest: GuestControl) => {
    control = guest;
    return types.isNativeError;
  };
  new Script(setupSource, { filename: 'newspaper-expression-setup.js' }).runInContext(context);
  const trampoline = new Script('runEditorialBatch()', { filename });
  return sharedContext = { context, control, trampoline };
}

/** Build a strict expression function with named bindings and truthy objects in conditions. */
function expressionFunction({ field, source }: EditorialExpression): string {
  const condition = /^(?:match|when(?:\[\d+\])?|weight\.adjustments\[\d+\]\.when)$/.test(field);
  // Keep object results inside the context while preserving scalar results for the audit.
  const normalize = condition ? "(value => value !== null && typeof value === 'object' ? true : value)" : '';
  return `function (bindings) {
  with (bindings) return (function () {
    'use strict';
    return ${normalize}((
${source}
    ));
  })();
}`;
}

/** Compile rule functions and definitions at script scope, away from the batch closure. */
function compileCatalogue(
  context: Context,
  expressions: readonly EditorialExpression[],
  definitions: FactDefinitions,
): GuestCatalogue {
  const facts = (['shortcuts', 'stakes'] as const).flatMap(group =>
    editorialShortcutSubjects.flatMap(kind => Object.entries(definitions[group]?.[kind] ?? {}).map(
      ([name, source]) => ({ group, kind, name, expression: { rule: 'constants', field: `${group}.${kind}.${name}`, source } }),
    )),
  );
  const sources = [...expressions, ...facts.map(({ expression }) => expression)];
  for (const expression of sources) validateExpression(expression);
  const functions = sources.map(expressionFunction);
  const rules = functions.slice(0, expressions.length);
  const getters = facts.map(({ group, kind, name }, index) =>
    `[...${JSON.stringify([group, kind, name])}, ${functions[expressions.length + index]}]`
  );
  let script: Script;
  try {
    script = new Script(`registerCatalogue([\n${rules.join(',\n')}\n], [\n${getters.join(',\n')}\n]);`, { filename });
  } catch (error) {
    // Locate V8 syntax errors that passed the Acorn expression check.
    for (let index = 0; index < functions.length; index++) {
      try {
        new Script(`(${functions[index]})`, { filename });
      } catch (syntaxError) {
        throw expressionError(sources[index], syntaxError);
      }
    }
    throw error;
  }
  return script.runInContext(context) as GuestCatalogue;
}

/** Keep live rows and add the deal marker used by agreement lookups. */
function adaptFacts(model: NewspaperFactModel): NewspaperFactModel {
  return {
    ...model,
    events: model.events.map(event => event.fields.deal?.value ? { ...event, hasDeal: true } : event),
  };
}

/** Copy the result containers while retaining source rows in first-use order. */
function copyResult(result: RawResult, expression: EditorialExpression): ExpressionResult {
  const sources = result.sources?.length ? { sources: Array.from(result.sources) } : {};
  return result.error === undefined
    ? { value: result.value, ...sources }
    : {
        error: {
          ...expression, message: result.error,
          ...(result.unreached ? { unreached: true } : {}),
          ...(result.hidden === undefined ? {} : { hidden: result.hidden }),
        },
        ...sources,
      };
}

/** Validate the batch, then run it with the check's existing fact runtime if available. */
async function evaluateBatch(
  batch: ExpressionBatch,
  expressions: readonly EditorialExpression[],
  catalogue: GuestCatalogue,
  checks: WeakMap<NewspaperFactModel, CheckRuntimes>,
): Promise<ExpressionResult[][][]> {
  for (const group of batch.groups) {
    const from = group.windowFromTurn;
    if (from !== undefined && (!batch.facts || !Number.isSafeInteger(from) || from < -1 || from > batch.facts.turn))
      throw new RangeError('Invalid editorial fact window start.');
    if (from !== undefined && batch.facts && from < batch.facts.earliestWindowTurn)
      throw new RangeError('Editorial fact window starts before the loaded evidence.');
    for (const index of group.expressions)
      if (!Number.isInteger(index) || index < 0 || index >= expressions.length)
        throw new RangeError(`Unknown editorial expression index ${index}.`);
  }

  const { context, control, trampoline } = editorialContext();
  const { facts, constants, globals } = batch;
  let check = facts && checks.get(facts);
  if (facts && !check) {
    check = { model: adaptFacts(facts), runtimes: new Map() };
    checks.set(facts, check);
  }
  // Batches in the same check must pass the same constants object to reuse the runtime.
  const runtime = check?.runtimes.get(constants);
  control.setBatch({
    catalogue, runtime, model: check?.model, wrap: facts && factModelWrap(facts),
    groups: facts ? batch.groups : JSON.stringify(batch.groups),
    constantsJson: runtime ? undefined : JSON.stringify(constants),
    globalsJson: JSON.stringify(globals),
  });
  let output: GuestOutput;
  try {
    output = trampoline.runInContext(context, { timeout: batchTimeoutMs }) as GuestOutput;
  } catch (error) {
    const slot = control.clearBatch();
    // A timeout can interrupt cleanup inside a fact view or shortcut.
    if (facts) checks.delete(facts);
    if (types.isNativeError(error) && (error as NodeJS.ErrnoException).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      const timing = slot === undefined ? ' between expressions' : '';
      const message = `Editorial expression batch timed out${timing} (limit: ${batchTimeoutMs} ms).`;
      throw slot === undefined ? new Error(message) : expressionError(expressions[slot], message);
    }
    throw error;
  }
  if (output.runtime) check?.runtimes.set(constants, output.runtime);
  return batch.groups.map(({ subjects, expressions: slots }, group) =>
    subjects.map((_, subject) => slots.map((slot, offset) =>
      copyResult(output.results[group][subject][offset], expressions[slot]))));
}

/** Recently compiled catalogues by content, so equal copies of a catalogue compile once. */
const recentRunners = new Map<string, ExpressionRunner>();
const recentRunnerLimit = 8;

/** Prepare one catalogue's expressions and reuse its fact runtimes across batches. */
export async function compileEditorialExpressions(
  definitions: readonly EditorialExpression[],
  options: FactDefinitions = {},
): Promise<ExpressionRunner> {
  const key = createHash('sha256')
    .update(JSON.stringify([definitions, options.shortcuts ?? null, options.stakes ?? null])).digest('base64');
  const recent = recentRunners.get(key);
  if (recent) {
    // Move the entry to the newest position.
    recentRunners.delete(key);
    recentRunners.set(key, recent);
    return recent;
  }
  const expressions = definitions.map(definition => ({ ...definition }));
  const catalogue = compileCatalogue(editorialContext().context, expressions, options);
  const checks = new WeakMap<NewspaperFactModel, CheckRuntimes>();
  const runner: ExpressionRunner = {
    /** Run the batch synchronously inside the context and expose its result as a promise. */
    evaluate: batch => evaluateBatch(batch, expressions, catalogue, checks),
  };
  recentRunners.set(key, runner);
  if (recentRunners.size > recentRunnerLimit) recentRunners.delete(recentRunners.keys().next().value!);
  return runner;
}
