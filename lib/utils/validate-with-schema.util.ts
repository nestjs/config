import type { StandardSchemaV1 } from '@standard-schema/spec';
import { getProperty, hasOwn } from './property-path.util.js';

/**
 * Joi defaults to `allowUnknown: false` and `abortEarly: true`, which would
 * reject the unrelated variables that are always present in `process.env` and
 * report only the first failure. Previous versions of this package overrode
 * both, so they remain the defaults for Joi schemas unless the user opts out.
 *
 * Joi's `pattern()` messages also quote the rejected value (`with value
 * {:[.]}`), after any conversion the schema applied to it. The default
 * templates below leave it out, so that a secret that fails its format rule
 * doesn't end up in the bootstrap error (and the logs).
 */
const JOI_DEFAULT_LIBRARY_OPTIONS = {
  abortEarly: false,
  allowUnknown: true,
};
const JOI_DEFAULT_MESSAGES = {
  'string.pattern.base':
    '{{#label}} fails to match the required pattern: {{#regex}}',
  'string.pattern.name': '{{#label}} fails to match the {{#name}} pattern',
  'string.pattern.invert.base':
    '{{#label}} matches the inverted pattern: {{#regex}}',
  'string.pattern.invert.name':
    '{{#label}} matches the inverted {{#name}} pattern',
};

const REDACTED = '[redacted]';

export interface StandardSchemaValidationResult {
  error?: Error;
  value: Record<string, any>;
}

/**
 * Validates config using a Standard Schema (e.g. Zod, Arktype). Returns a
 * promise only if the schema validates asynchronously.
 * @see https://standardschema.dev/
 */
export function validateWithStandardSchema(
  schema: StandardSchemaV1,
  config: Record<string, any>,
  options?: StandardSchemaV1.Options,
): StandardSchemaValidationResult | Promise<StandardSchemaValidationResult> {
  const result = schema['~standard'].validate(
    config,
    getLibraryOptions(schema, options),
  );
  return typeof (result as PromiseLike<unknown>)?.then === 'function'
    ? Promise.resolve(result).then(settled =>
        toValidationResult(settled, config),
      )
    : toValidationResult(result as StandardSchemaV1.Result<unknown>, config);
}

function toValidationResult(
  result: StandardSchemaV1.Result<unknown>,
  config: Record<string, any>,
): StandardSchemaValidationResult {
  // A falsy "issues" value indicates success, see https://standardschema.dev/
  if (result.issues) {
    return {
      error: new Error(formatIssues(result.issues, config)),
      value: config,
    };
  }
  return { value: result.value as Record<string, any> };
}

/**
 * Returns the names of the variables a schema declares, or `undefined` if they
 * can't be told from the schema (e.g. an Arktype one). Looks into the schemas
 * that wrap or combine objects (e.g. a Zod object followed by a "transform").
 * "output" is what the schema returned, which tells the options of a union
 * that matched from the others.
 */
export function getDeclaredKeys(
  schema: StandardSchemaV1,
  output: Record<string, any>,
): Set<string> | undefined {
  try {
    const keys =
      schema['~standard'].vendor === 'joi'
        ? getJoiKeys((schema as any).describe())
        : getObjectKeys(schema, output);
    return keys && new Set(keys);
  } catch {
    return undefined;
  }
}

/**
 * Returns the keys of a Joi schema description, including the ones that only
 * some of its alternatives or conditions declare
 */
function getJoiKeys(description: any): string[] | undefined {
  const getBranchKeys = (branch: any): (string[] | undefined)[] =>
    [
      branch.schema,
      branch.then,
      branch.otherwise,
      // Conditions of a "switch"
      ...(branch.switch ?? []).flatMap((item: any) => [
        item.then,
        item.otherwise,
      ]),
    ]
      .filter(Boolean)
      .map(getJoiKeys);

  if (description?.type === 'alternatives') {
    return mergeKeys((description.matches ?? []).flatMap(getBranchKeys));
  }
  if (description?.type !== 'object') {
    return undefined;
  }
  const conditionalKeys = (description.whens ?? [])
    .flatMap(getBranchKeys)
    .flatMap((keys: string[] | undefined) => keys ?? []);
  // Names that only a pattern declares can't be listed
  return !description.keys && description.patterns
    ? undefined
    : [...Object.keys(description.keys ?? {}), ...conditionalKeys];
}

/**
 * Returns the keys of a Zod or Valibot schema
 */
function getObjectKeys(
  schema: any,
  output: Record<string, any>,
): string[] | undefined {
  const shape = schema?.shape ?? schema?.entries;
  if (shape && typeof shape === 'object') {
    return Object.keys(shape);
  }
  // Definition of a Zod schema, Valibot has the same on the schema itself
  const def = schema?._zod?.def ?? schema?._def ?? schema;
  if (!def) {
    return undefined;
  }
  const getKeys = (inner: unknown) => getObjectKeys(inner, output);

  if (def.left && def.right) {
    return mergeKeys([getKeys(def.left), getKeys(def.right)]);
  }
  if (def.in && def.out) {
    // One of them is a function in a "transform" or "preprocess"
    const keys = [getKeys(def.in), getKeys(def.out)].filter(Boolean);
    return keys.length ? mergeKeys(keys) : undefined;
  }
  if (Array.isArray(def.options)) {
    const options: (string[] | undefined)[] = def.options.map(getKeys);
    const keys = mergeKeys(options);
    // A variable that only an option that didn't match declares was not
    // removed by the schema, it is unknown to the option that matched
    return def.type === 'intersect'
      ? keys
      : keys?.filter(
          key =>
            hasOwn(output, key) ||
            options.every(optionKeys => optionKeys?.includes(key)),
        );
  }
  if (typeof def.getter === 'function') {
    return getKeys(def.getter());
  }
  const inner =
    def.innerType ??
    def.wrapped ??
    // Zod 3 effects and branded types
    def.schema ??
    (typeof def.type === 'object' ? def.type : undefined);
  if (inner) {
    return getKeys(inner);
  }
  // Valibot pipe that starts with another schema (its first item is the
  // schema without the pipe)
  return Array.isArray(def.pipe)
    ? def.pipe.slice(1).map(getKeys).find(Boolean)
    : undefined;
}

/**
 * Returns `undefined` if the keys of one of the schemas are not known
 */
function mergeKeys(
  schemasKeys: (string[] | undefined)[],
): string[] | undefined {
  return schemasKeys.length && schemasKeys.every(keys => keys !== undefined)
    ? schemasKeys.flat()
    : undefined;
}

function getLibraryOptions(
  schema: StandardSchemaV1,
  options?: StandardSchemaV1.Options,
): StandardSchemaV1.Options | undefined {
  if (schema['~standard'].vendor !== 'joi') {
    return options;
  }
  const libraryOptions = options?.libraryOptions as
    Record<string, any> | undefined;
  return {
    ...options,
    libraryOptions: {
      ...JOI_DEFAULT_LIBRARY_OPTIONS,
      ...libraryOptions,
      messages: { ...JOI_DEFAULT_MESSAGES, ...libraryOptions?.messages },
    },
  };
}

function formatIssues(
  issues: ReadonlyArray<StandardSchemaV1.Issue>,
  config: Record<string, any>,
): string {
  return issues
    .map(issue => {
      const message = getRejectedValues(issue, config).reduce<string>(
        redactValue,
        issue.message,
      );
      const path = formatIssuePath(issue.path);
      return path ? `${path}: ${message}` : message;
    })
    .join('\n');
}

/**
 * Returns the values a message may quote: the variable as it was given to the
 * schema, and the value the failing check received. They differ once the
 * schema has converted the variable (e.g. trimmed it, split it into a list or
 * parsed it), and only the library knows the latter: Valibot reports it on
 * the issue as "input" and "received", Zod 3 as "received".
 */
function getRejectedValues(
  issue: StandardSchemaV1.Issue,
  config: Record<string, any>,
): unknown[] {
  const { input, received } = issue as { input?: unknown; received?: unknown };
  return [getIssueValue(issue, config), input, received];
}

function getIssueValue(
  issue: StandardSchemaV1.Issue,
  config: Record<string, any>,
): unknown {
  let value: unknown = config;
  for (const segment of issue.path ?? []) {
    value = getProperty(
      value,
      typeof segment === 'object' && segment !== null ? segment.key : segment,
    );
  }
  return issue.path?.length ? value : undefined;
}

/**
 * Takes the rejected value out of the message (some schema libraries quote
 * it), as it may be a secret that only has a typo
 */
function redactValue(message: string, value: unknown): string {
  if (typeof value === 'bigint' || Number.isFinite(value)) {
    // Numbers are not quoted (e.g. Valibot's "received 70000")
    return message
      .split(' ')
      .map(word => (word === String(value) ? REDACTED : word))
      .join(' ');
  }
  if (typeof value !== 'string' || value === '') {
    return message;
  }
  const quotedValues = [JSON.stringify(value), `"${value}"`, `'${value}'`];
  // Valibot's "received" is quoted already, and may be only a part of the
  // value (e.g. for "startsWith") or describe it (e.g. for "parseJson")
  if (value.length > 2 && value.startsWith('"') && value.endsWith('"')) {
    quotedValues.push(value);
  }
  return quotedValues.reduce(
    (result, quoted) => result.split(quoted).join(REDACTED),
    message,
  );
}

function formatIssuePath(path: StandardSchemaV1.Issue['path']): string {
  return (path ?? [])
    .map(segment =>
      typeof segment === 'object' && segment !== null
        ? String(segment.key)
        : String(segment),
    )
    .join('.');
}
