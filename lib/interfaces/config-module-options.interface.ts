import type { StandardSchemaV1 } from '@standard-schema/spec';
import { DotenvExpandOptions } from 'dotenv-expand';
import { Parser } from '../types/index.js';
import { ConfigFactory } from './config-factory.interface.js';

/**
 * @publicApi
 */
export interface ConfigModuleOptions<
  ValidationOptions extends StandardSchemaV1.Options = StandardSchemaV1.Options,
> {
  /**
   * If "true", values from the process.env object will be cached in the memory.
   * This improves the overall application performance.
   * See: https://github.com/nodejs/node/issues/3104
   */
  cache?: boolean;

  /**
   * If "true", registers `ConfigModule` as a global module.
   * See: https://docs.nestjs.com/modules#global-modules
   */
  isGlobal?: boolean;

  /**
   * If "true", environment files (`.env`) will be ignored.
   */
  ignoreEnvFile?: boolean;

  /**
   * If "true", predefined environment variables will not be validated.
   * @deprecated Use `validatePredefined` instead.
   */
  ignoreEnvVars?: boolean;

  /**
   * Path to the environment file(s) to be loaded.
   */
  envFilePath?: string | string[];

  /**
   * Custom function to validate environment variables. It takes an object containing environment
   * variables as input and outputs validated environment variables.
   * If exception is thrown in the function (or the promise it returns is rejected) it would prevent
   * the application from bootstrapping.
   * Also, environment variables can be edited through this function, changes
   * will be reflected in the process.env object (except for variables that
   * were already set there, and that "override" doesn't replace from the
   * .env file).
   * Cannot be combined with `validationSchema` (call the schema from this
   * function instead).
   */
  validate?: (
    config: Record<string, any>,
  ) => Record<string, any> | Promise<Record<string, any>>;

  /**
   * If "true", predefined environment variables will be validated.
   * Predefined environment variables are process variables (process.env variables) that were set before the module was imported.
   * For example, if you start your application with `PORT=3000 node main.js`, then `PORT` is a predefined environment variable.
   * Variables that were loaded by the `ConfigModule` from the .env file are not considered predefined.
   * If "false", a predefined variable takes precedence over a different value from the .env file, and
   * `ConfigService#get` returns it as it is (not validated or converted).
   * @default true
   */
  validatePredefined?: boolean;

  /**
   * If "true", process environment variables (process.env) will be ignored and not picked up by the `ConfigService#get` method.
   * Variables declared by the `validationSchema` are still served (validated), even if they come from process.env.
   * A variable it doesn't declare is served only if its value comes from the .env file, not if a predefined
   * variable with a different value takes precedence over it.
   * If the declared variables can't be told from the schema (e.g. an Arktype one, or a Joi object with only a
   * `pattern()`), whatever it returns is served.
   * With a `validate` function, whatever it returns is served, so it should only return the variables it validates.
   * It applies to the application's `ConfigService`, so also to the variables other `forRoot()` calls validate.
   * @default false
   */
  skipProcessEnv?: boolean;

  /**
   * Environment variables validation schema (Standard Schema, e.g. Zod, Arktype).
   * Cannot be combined with `validate`.
   * @see https://standardschema.dev/
   */
  validationSchema?: StandardSchemaV1;

  /**
   * Options to pass to the Standard Schema validation.
   */
  validationOptions?: ValidationOptions;

  /**
   * Array of custom configuration files to be loaded.
   * See: https://docs.nestjs.com/techniques/configuration
   */
  load?: Array<ConfigFactory | Promise<ConfigFactory>>;

  /**
   * A boolean value indicating the use of expanded variables, or object
   * containing options to pass to dotenv-expand.
   * If .env contains expanded variables, they'll only be parsed if
   * this property is set to true.
   */
  expandVariables?: boolean | DotenvExpandOptions;

  /**
   * If "true", existing environment variables will be overridden by values from the .env file.
   * Only the variables the .env file defines are overridden.
   * @default false
   */
  override?: boolean;

  /**
   * A function used to parse a buffer into a configuration object.
   */
  parser?: Parser;
}
