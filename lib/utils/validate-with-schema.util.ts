import type { StandardSchemaV1 } from '@standard-schema/spec';
import { getProperty } from './property-path.util.js';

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
 * Returns the names of the variables an object schema declares, or
 * `undefined` if they can't be told from the schema (e.g. a Zod object
 * wrapped in a "transform").
 */
export function getDeclaredKeys(
  schema: StandardSchemaV1,
): Set<string> | undefined {
  const untypedSchema = schema as any;
  try {
    const keys =
      schema['~standard'].vendor === 'joi'
        ? untypedSchema.describe?.().keys
        : // Zod and Valibot objects
          (untypedSchema.shape ?? untypedSchema.entries);
    return keys && typeof keys === 'object'
      ? new Set(Object.keys(keys))
      : undefined;
  } catch {
    return undefined;
  }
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
