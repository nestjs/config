import { DynamicModule, Module } from '@nestjs/common';
import { FactoryProvider, Provider } from '@nestjs/common/interfaces/index.js';
import { isObject } from '@nestjs/common/utils/shared.utils.js';
import { DotenvExpandOptions, expand } from 'dotenv-expand';
import { resolve } from 'path';
import {
  ConfigLoadedModule,
  ConfigLoadedSignal,
} from './config-loaded.module.js';
import { ConfigHostModule } from './config-host.module.js';
import {
  CONFIGURATION_LOADED,
  CONFIGURATION_LOADER,
  CONFIGURATION_MODULE_ID,
  CONFIGURATION_SERVICE_TOKEN,
  CONFIGURATION_TOKEN,
  LOAD_FACTORY_ENV,
  VALIDATED_ENV_LOADER,
  VALIDATED_ENV_PROPNAME,
} from './config.constants.js';
import { ConfigService } from './config.service.js';
import { ConfigFactory, ConfigModuleOptions } from './interfaces/index.js';
import { ConfigFactoryKeyHost, getDefaultParser } from './utils/index.js';
import { createConfigProvider } from './utils/create-config-factory.util.js';
import { isEnvVariableName } from './utils/env-variable-name.util.js';
import { getRegistrationToken } from './utils/get-registration-token.util.js';
import { mergeConfigObject } from './utils/merge-configs.util.js';
import { hasOwn } from './utils/property-path.util.js';
import { readEnvFiles } from './utils/read-env-files.util.js';
import {
  getDeclaredKeys,
  StandardSchemaValidationResult,
  validateWithStandardSchema,
} from './utils/validate-with-schema.util.js';
import { ValidatedEnv, ValidatedEnvLayer } from './utils/validated-env.util.js';

interface LoadedEnv {
  envFileConfig: Record<string, any>;
  predefinedEnv: Map<string, string | undefined>;
  expandOptions: DotenvExpandOptions;
  // Validated variables (or only the ones an "override" call replaced), for
  // "ConfigService#get"
  validatedEnv?: Omit<ValidatedEnvLayer, 'callIndex'>;
}

type ValidatedConfig = Record<string, any> | undefined;

// What "forRoot" read before validation, to validate and assign it
interface PreparedEnv {
  envFileConfig: Record<string, any>;
  predefinedEnv: Map<string, string | undefined>;
  expandOptions: DotenvExpandOptions;
  // The validator's input
  config: Record<string, any>;
  // Copy of the validator's input, taken before a "validate" function can
  // mutate it
  input: Record<string, any>;
  // Variables of the env files
  fileKeys: Set<string>;
  // Variables whose value comes from process.env (not from the env files)
  envOnlyKeys: Set<string>;
  // Variables the schema doesn't declare that it serves (filled in by the
  // validation)
  undeclaredKeys: Set<string>;
  // Predefined variables that are empty, which the env files replace
  replaceableKeys: Set<string>;
  validatePredefined: boolean;
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as PromiseLike<T>).then === 'function'
  );
}

// Name under which "expandVariables" passes the value a variable had before
// the env file was loaded, for the variable's references to itself
const PREVIOUS_VALUE_PREFIX = 'NESTJS_CONFIG_PREVIOUS_VALUE_OF_';

/**
 * @publicApi
 */
@Module({
  imports: [ConfigHostModule],
  providers: [
    {
      provide: ConfigService,
      // Waits until "forRoot" has loaded the configuration (e.g. from async
      // "load" factories), so that it isn't read before it's complete
      useFactory: async (
        configService: ConfigService,
        configLoaded?: ConfigLoadedSignal,
      ) => {
        await configLoaded?.promise;
        return configService;
      },
      inject: [
        CONFIGURATION_SERVICE_TOKEN,
        { token: CONFIGURATION_LOADED, optional: true },
      ],
    },
  ],
  exports: [ConfigHostModule, ConfigService],
})
export class ConfigModule {
  /**
   * This promise resolves when parser completes loading environment variables.
   * When "ignoreEnvFile" is set to true, then it will resolve immediately after the
   * "ConfigModule#forRoot" method is called.
   * If "forRoot" is called more than once, it resolves once every call that is
   * in progress has loaded its environment variables, or failed to.
   */
  public static get envVariablesLoaded(): Promise<void> {
    return this._envVariablesLoaded.then(() => this.waitForPendingEnvLoads());
  }

  private static environmentVariablesLoadedSignal: () => void;
  private static readonly _envVariablesLoaded = new Promise<void>(
    resolve => (ConfigModule.environmentVariablesLoadedSignal = resolve),
  );
  private static readonly pendingEnvLoads = new Set<Promise<unknown>>();
  // Variables that "forRoot" (or "ConfigService#set") wrote to process.env,
  // with the value they were given
  private static readonly loadedEnv = new Map<string, string | undefined>();
  // Variables that "forRoot" wrote to process.env as converted (or added) by
  // its validator, with the value it wrote, the input it was converted from
  // (none for one the validator added) and the validator
  private static readonly convertedEnv = new Map<
    string,
    { value: string; input: string | undefined; validator: unknown }
  >();
  // Number of "forRoot" calls so far, which orders their env files
  private static forRootCalls = 0;
  // Id of the modules "forFeature" returned for a factory, and their number
  private static readonly featureIds = new WeakMap<ConfigFactory, string>();
  private static forFeatureFactories = 0;
  // Settles once the last "forRoot" call that waits for its validator (or for
  // an earlier call) has assigned its variables to process.env
  private static unfinishedEnvLoad?: Promise<void>;

  /**
   * Loads environment variables based on the "ignoreEnvFile" flag and "envFilePath" value.
   * Additionally, registers custom configurations globally.
   * @param options
   */
  static async forRoot(
    options: ConfigModuleOptions = {},
  ): Promise<DynamicModule> {
    const callIndex = this.forRootCalls++;
    const loadingEnv = (async () => this.loadEnvInOrder(options))();
    this.pendingEnvLoads.add(loadingEnv);
    let loadedEnv: LoadedEnv;
    try {
      loadedEnv = await loadingEnv;
    } finally {
      this.pendingEnvLoads.delete(loadingEnv);
      // Also after a failure, for "registerWhen" calls not to wait forever
      this.environmentVariablesLoadedSignal();
    }
    return this.createDynamicModule(options, loadedEnv, callIndex);
  }

  /**
   * Registers configuration object (partial registration).
   * @param config
   */
  static forFeature(config: ConfigFactory): DynamicModule {
    const configProvider = createConfigProvider(
      config as ConfigFactory & ConfigFactoryKeyHost,
    );
    const serviceProvider = {
      provide: ConfigService,
      useFactory: async (
        configService: ConfigService,
        _loader: unknown,
        configLoaded?: ConfigLoadedSignal,
      ) => {
        await configLoaded?.promise;
        return configService;
      },
      inject: [
        CONFIGURATION_SERVICE_TOKEN,
        CONFIGURATION_LOADER,
        { token: CONFIGURATION_LOADED, optional: true },
      ],
    };

    let featureId = this.featureIds.get(config);
    if (featureId === undefined) {
      featureId = `forFeature:${this.forFeatureFactories++}`;
      this.featureIds.set(config, featureId);
    }

    return {
      module: ConfigModule,
      providers: [
        configProvider,
        serviceProvider,
        // The same factory is one module, different ones are not merged (see
        // "createDynamicModule")
        { provide: CONFIGURATION_MODULE_ID, useValue: featureId },
        {
          provide: CONFIGURATION_LOADER,
          useFactory: (
            host: Record<string, any>,
            partialConfig: Record<string, any>,
          ) => {
            this.mergePartial(host, partialConfig, configProvider);
          },
          inject: [CONFIGURATION_TOKEN, configProvider.provide],
        },
      ],
      exports: [ConfigService, configProvider.provide],
    };
  }

  /**
   * Loads the env files of a "forRoot" call once the earlier calls that are
   * still waiting for their validator have assigned their variables to
   * process.env. Otherwise this call would read process.env without them,
   * and assign its own first. A call that waits for nothing loads at once.
   */
  private static loadEnvInOrder(
    options: ConfigModuleOptions,
  ): LoadedEnv | Promise<LoadedEnv> {
    const previous = this.unfinishedEnvLoad;
    const loading = previous
      ? previous.then(() => this.loadEnv(options))
      : this.loadEnv(options);
    if (isPromiseLike(loading)) {
      // Settles either way: a call that fails doesn't stop the next ones
      const settled = loading.then(
        () => undefined,
        () => undefined,
      );
      this.unfinishedEnvLoad = settled;
      void settled.then(() => {
        if (this.unfinishedEnvLoad === settled) {
          this.unfinishedEnvLoad = undefined;
        }
      });
    }
    return loading;
  }

  /**
   * Loads, validates and assigns to process.env the variables of a "forRoot"
   * call. Returns a promise only if the validator does (so a call without
   * one assigns its variables before "forRoot" returns).
   */
  private static loadEnv(
    options: ConfigModuleOptions,
  ): LoadedEnv | Promise<LoadedEnv> {
    const prepared = this.prepareEnv(options);
    const validating = this.validateEnv(options, prepared);
    return isPromiseLike<ValidatedConfig>(validating)
      ? Promise.resolve(validating).then(validatedEnvConfig =>
          this.assignEnv(options, prepared, validatedEnvConfig),
        )
      : this.assignEnv(options, prepared, validating);
  }

  private static prepareEnv(options: ConfigModuleOptions): PreparedEnv {
    // Only one of them would run, and the other would be skipped silently
    if (options.validate && options.validationSchema) {
      throw new Error(
        'The "validate" and "validationSchema" options of "ConfigModule.forRoot()" cannot be used together',
      );
    }
    const envFilePaths = Array.isArray(options.envFilePath)
      ? options.envFilePath
      : [options.envFilePath || resolve(process.cwd(), '.env')];
    const parser = options.parser ?? getDefaultParser();
    const expandOptions: DotenvExpandOptions =
      typeof options.expandVariables === 'object'
        ? options.expandVariables
        : {};

    const envFileConfig = options.ignoreEnvFile
      ? {}
      : readEnvFiles(envFilePaths, parser);
    // Variable that still has the value an earlier "forRoot" loaded is not
    // predefined (e.g. app bootstrapped again in the same process), and
    // neither is one that "override" replaces with the env file's value
    const predefinedEnv = new Map(
      Object.entries(process.env).filter(
        ([key, value]) =>
          this.loadedEnv.get(key) !== value &&
          !(options.override && hasOwn(envFileConfig, key)),
      ),
    );
    // What this call reads from process.env (see "getUnconvertedEnv")
    const unconvertedEnv = this.getUnconvertedEnv(
      options.validate ?? options.validationSchema,
      envFileConfig,
    );
    let config: Record<string, any> = { ...envFileConfig };
    // Predefined variable that is empty is replaced by the expanded value from
    // the env file, same as in dotenv-expand
    let replaceableKeys = new Set<string>();
    if (options.expandVariables) {
      config = this.expandVariables(
        config,
        expandOptions,
        unconvertedEnv,
        options.override,
      );
      replaceableKeys = new Set(
        options.override
          ? []
          : Object.keys(config).filter(key => process.env[key] === ''),
      );
    }
    const fileKeys = new Set(Object.keys(config));
    const env = { ...unconvertedEnv };
    replaceableKeys.forEach(key => delete env[key]);

    const validatePredefined =
      !options.ignoreEnvVars && options.validatePredefined !== false;
    if (validatePredefined) {
      config = options.override ? { ...env, ...config } : { ...config, ...env };
    }
    // Copy of the validator's input, taken before a "validate" function can
    // mutate it
    const input = { ...config };
    // Variables whose value comes from process.env: the ones no env file
    // defines, and the predefined ones that take precedence over a different
    // value of the env file (compared with the file as it is, as the expanded
    // value of a predefined variable is already the one of process.env)
    const envOnlyKeys = new Set(
      validatePredefined
        ? Object.keys(env).filter(
            key =>
              !fileKeys.has(key) ||
              (predefinedEnv.has(key) && env[key] !== envFileConfig[key]),
          )
        : [],
    );
    return {
      envFileConfig,
      predefinedEnv,
      expandOptions,
      config,
      input,
      fileKeys,
      envOnlyKeys,
      undeclaredKeys: new Set(),
      replaceableKeys,
      validatePredefined,
    };
  }

  /**
   * Runs the validator of a "forRoot" call. Returns a promise only if the
   * validator does.
   */
  private static validateEnv(
    options: ConfigModuleOptions,
    { config, input, envOnlyKeys, undeclaredKeys }: PreparedEnv,
  ): ValidatedConfig | PromiseLike<ValidatedConfig> {
    if (options.validate) {
      return options.validate(config);
    }
    const schema = options.validationSchema;
    if (!schema) {
      return undefined;
    }
    const mergeResult = ({
      error,
      value: validatedConfig,
    }: StandardSchemaValidationResult) => {
      if (error) {
        throw new Error(`Config validation error: ${error.message}`);
      }
      return this.mergeUndeclaredVariables(
        input,
        validatedConfig,
        getDeclaredKeys(schema, validatedConfig),
        // "skipProcessEnv" keeps undeclared variables of process.env out
        options.skipProcessEnv ? envOnlyKeys : new Set(),
        undeclaredKeys,
      );
    };
    const result = validateWithStandardSchema(
      schema,
      config,
      options.validationOptions,
    );
    return isPromiseLike(result)
      ? Promise.resolve(result).then(mergeResult)
      : mergeResult(result);
  }

  /**
   * Assigns the variables of a "forRoot" call to process.env, once they have
   * been validated
   */
  private static assignEnv(
    options: ConfigModuleOptions,
    {
      envFileConfig,
      predefinedEnv,
      expandOptions,
      config,
      input,
      fileKeys,
      envOnlyKeys,
      undeclaredKeys,
      replaceableKeys,
      validatePredefined,
    }: PreparedEnv,
    validatedEnvConfig: ValidatedConfig,
  ): LoadedEnv {
    // "override" replaces the variables of the env file, not the ones only
    // process.env has (which the validator may also have returned)
    const assignableKeys = options.override ? fileKeys : replaceableKeys;
    const overriddenKeys = options.override ? fileKeys : new Set<string>();
    let validatedEnv: LoadedEnv['validatedEnv'];
    if (isObject(validatedEnvConfig)) {
      const hiddenKeys = new Set<string>();
      for (const key of Object.keys(validatedEnvConfig)) {
        // "undefined" is a removal only if the validator was given a value
        if (validatedEnvConfig[key] === undefined && input[key] === undefined) {
          hiddenKeys.add(key);
        }
      }
      // Unless predefined variables are validated, "get" returns them as
      // they are, not the different values from the env file that they take
      // precedence over (unless the app skips process.env). With "override",
      // the variables of the env file are not predefined
      const predefinedKeys = new Set<string>();
      if (!validatePredefined) {
        for (const [key, value] of predefinedEnv) {
          if (!replaceableKeys.has(key) && value !== input[key]) {
            predefinedKeys.add(key);
          }
        }
      }
      validatedEnv = {
        values: validatedEnvConfig,
        hiddenKeys,
        convertedKeys: this.getConvertedKeys(validatedEnvConfig, input),
        processEnvKeys: new Set(
          [...undeclaredKeys].filter(key => envOnlyKeys.has(key)),
        ),
        predefinedKeys,
        overriddenKeys,
      };
      this.assignVariablesToProcess(
        validatedEnvConfig,
        assignableKeys,
        input,
        options.validate ?? options.validationSchema,
      );
    } else {
      this.assignVariablesToProcess(config, assignableKeys, input);
      if (options.override) {
        // Only for the variables it replaced, which the earlier calls'
        // validated values no longer serve
        validatedEnv = {
          values: {},
          hiddenKeys: new Set(),
          convertedKeys: new Set(),
          processEnvKeys: new Set(),
          predefinedKeys: new Set(),
          overriddenKeys,
        };
      }
    }
    return { envFileConfig, predefinedEnv, expandOptions, validatedEnv };
  }

  private static async createDynamicModule(
    options: ConfigModuleOptions,
    { envFileConfig, predefinedEnv, expandOptions, validatedEnv }: LoadedEnv,
    callIndex: number,
  ): Promise<DynamicModule> {
    const isConfigToLoad = options.load && options.load.length;
    const configFactory = await Promise.all(options.load || []);
    const configProviders = configFactory
      .map(factory =>
        createConfigProvider(
          factory as ConfigFactory & ConfigFactoryKeyHost,
          LOAD_FACTORY_ENV,
        ),
      )
      .filter(item => item);

    const configProviderTokens = configProviders.map(item => item.provide);
    const providers: Provider[] = [...configProviders];
    if (isConfigToLoad) {
      // What "load" factories get as their argument
      providers.push({
        provide: LOAD_FACTORY_ENV,
        useValue: validatedEnv?.values ?? process.env,
      });
      providers.push({
        provide: CONFIGURATION_LOADER,
        useFactory: (
          host: Record<string, any>,
          ...configurations: Record<string, any>[]
        ) => {
          configurations.forEach((item, index) =>
            this.mergePartial(host, item, configProviders[index]),
          );
        },
        inject: [CONFIGURATION_TOKEN, ...configProviderTokens],
      });
    }
    if (validatedEnv) {
      providers.push({
        provide: VALIDATED_ENV_LOADER,
        useFactory: (host: Record<string | symbol, any>) => {
          (host[VALIDATED_ENV_PROPNAME] ??= new ValidatedEnv()).add({
            ...validatedEnv,
            callIndex,
          });
        },
        inject: [CONFIGURATION_TOKEN],
      });
    }
    providers.push({
      provide: ConfigService,
      useFactory: (
        configService: ConfigService,
        configLoaded: ConfigLoadedSignal,
      ) => {
        const untypedConfigService = configService as any;
        if (options.cache) {
          untypedConfigService.isCacheEnabled = true;
        }
        if (options.skipProcessEnv) {
          untypedConfigService.skipProcessEnv = true;
        }

        // Env file definitions are only used by "set", to update expanded
        // variables. They are the ones loaded (and validated) here, the files
        // are not read again. Every "forRoot" call of the app adds its own,
        // with its settings
        untypedConfigService.addEnvSource(callIndex, {
          envFileConfig,
          expand: !!options.expandVariables,
          override: !!options.override,
          expansionEnv: expandOptions.processEnv,
          predefinedEnv,
        });
        untypedConfigService.setLoadedEnv(this.loadedEnv);
        configLoaded.resolve();
        return configService;
      },
      // Waits for the configuration to be loaded and validated
      inject: [
        CONFIGURATION_SERVICE_TOKEN,
        CONFIGURATION_LOADED,
        ...(isConfigToLoad ? [CONFIGURATION_LOADER] : []),
        ...(validatedEnv ? [VALIDATED_ENV_LOADER] : []),
      ],
    });

    return {
      module: ConfigModule,
      global: options.isGlobal,
      imports: [ConfigLoadedModule],
      providers: [
        ...providers,
        // Not a factory: "deep-hash" sees only the source text of functions
        { provide: CONFIGURATION_MODULE_ID, useValue: `forRoot:${callIndex}` },
      ],
      exports: [ConfigService, ...configProviderTokens],
    };
  }

  private static async waitForPendingEnvLoads(): Promise<void> {
    while (this.pendingEnvLoads.size > 0) {
      await Promise.allSettled(this.pendingEnvLoads);
    }
  }

  private static expandVariables(
    config: Record<string, any>,
    expandOptions: DotenvExpandOptions,
    unconvertedEnv: Record<string, string | undefined>,
    override?: boolean,
  ): Record<string, any> {
    // "dotenv-expand" writes the expanded values to "processEnv". Unless the
    // options name a target, it gets a copy of process.env: the values are
    // assigned to process.env once they have been validated
    const target = expandOptions.processEnv;
    const processEnv: Record<string, any> = { ...(target ?? unconvertedEnv) };
    if (override) {
      // "dotenv-expand" gives precedence to the values that are already
      // present in "processEnv" over the ones parsed from the file, which
      // would silently undo the "override" option. The variables the file
      // defines are removed from the copy, so that they are expanded from the
      // file instead (and a self-reference doesn't expand forever). A
      // variable's references to itself still mean the value it had before
      // (e.g. "PATH=/opt/bin:$PATH"), under another name
      for (const key of Object.keys(config)) {
        const previousValue = processEnv[key];
        delete processEnv[key];
        if (typeof config[key] !== 'string' || previousValue === undefined) {
          continue;
        }
        // A name nothing else uses: a variable of the files (or of the
        // environment) named like it would otherwise replace the previous
        // value, or be replaced by it
        let alias = `${PREVIOUS_VALUE_PREFIX}${key}`;
        while (hasOwn(config, alias) || hasOwn(processEnv, alias)) {
          alias = `_${alias}`;
        }
        const value = this.renameSelfReferences(config[key], key, alias);
        if (value !== config[key]) {
          config[key] = value;
          processEnv[alias] = previousValue;
        }
      }
    }
    const expanded =
      expand({ ...expandOptions, parsed: config, processEnv }).parsed || config;
    if (target) {
      Object.assign(target, expanded);
    }
    return expanded;
  }

  /**
   * Object schemas strip the properties they don't declare (e.g. Zod), so the
   * undeclared variables are merged back in to keep them available through
   * process.env and ConfigService. Variables the schema declares are taken
   * from its output only, so a variable it removed (e.g. Joi's `strip()`)
   * stays removed.
   */
  private static mergeUndeclaredVariables(
    input: Record<string, any>,
    output: Record<string, any>,
    declaredKeys: Set<string> | undefined,
    excludedKeys: Set<string>,
    // Filled in with the variables of the result the schema doesn't declare
    undeclaredKeys: Set<string>,
  ): Record<string, any> {
    // A value that is not the one of the input was made by the schema (e.g. a
    // variable that a "transform" adds), so it isn't an undeclared variable
    // that the schema passed through
    const isDeclared = (key: string) =>
      declaredKeys?.has(key) ||
      (hasOwn(output, key) && (!declaredKeys || output[key] !== input[key]));
    const merged: Record<string, any> = {};
    for (const [key, value] of Object.entries(input)) {
      if (isDeclared(key)) {
        // Replaced by the value from the output below, unless the schema
        // removed it: "undefined" then keeps ConfigService from looking it up
        // in process.env, where a predefined variable still has its raw value
        merged[key] = undefined;
      } else if (!excludedKeys.has(key)) {
        merged[key] = value;
      }
    }
    for (const [key, value] of Object.entries(output)) {
      if (isDeclared(key) || !excludedKeys.has(key)) {
        merged[key] = value;
      }
    }
    for (const key of Object.keys(merged)) {
      if (!isDeclared(key)) {
        undeclaredKeys.add(key);
      }
    }
    return merged;
  }

  /**
   * Returns the variables the validator converted (or added), as opposed to
   * the ones it passed through as they were
   */
  private static getConvertedKeys(
    validatedEnv: Record<string, any>,
    input: Record<string, any>,
  ): Set<string> {
    return new Set(
      Object.keys(validatedEnv).filter(
        key => !hasOwn(input, key) || validatedEnv[key] !== input[key],
      ),
    );
  }

  /**
   * Replaces the references a value makes to its own variable ("key") with
   * references to "alias", in the syntax of dotenv-expand
   */
  private static renameSelfReferences(
    value: string,
    key: string,
    alias: string,
  ): string {
    // Names with an operator character can't be referenced as a whole
    if (/[:+-]/.test(key)) {
      return value;
    }
    const name = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let renamed = value.replace(
      new RegExp(`(?<!\\\\)\\$\\{${name}(?=[:+}-])`, 'g'),
      () => `\${${alias}`,
    );
    if (/^[A-Za-z_]\w*$/.test(key)) {
      renamed = renamed.replace(
        new RegExp(`(?<!\\\\)\\$${name}(?!\\w)`, 'g'),
        () => `\${${alias}}`,
      );
    }
    return renamed;
  }

  /**
   * Returns a copy of process.env in which a variable that still has the
   * value a validator converted it to (written by an earlier "forRoot") has
   * the value it was converted from, if this call validates that value with
   * the same validator or its own env file defines the same value. It then
   * converts the same input again, instead of converting the output (e.g.
   * "/api/v1" to "/api/v1/v1"), and another validator never gets a value the
   * earlier one replaced (e.g. clamped). A variable the validator added (e.g.
   * a default) is left out when the same validator runs again, so that it
   * adds it again.
   */
  private static getUnconvertedEnv(
    validator: unknown,
    envFileConfig: Record<string, unknown>,
  ): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env };
    for (const [key, converted] of this.convertedEnv) {
      if (env[key] !== converted.value) {
        continue;
      }
      const isSameValidator = !!validator && converted.validator === validator;
      if (converted.input === undefined) {
        if (isSameValidator) {
          delete env[key];
        }
      } else if (
        isSameValidator ||
        (hasOwn(envFileConfig, key) && envFileConfig[key] === converted.input)
      ) {
        env[key] = converted.input;
      }
    }
    return env;
  }

  /**
   * Assigns the variables that are not in process.env yet, and the
   * "replaceable" ones (e.g. the variables of the env file with "override")
   */
  private static assignVariablesToProcess(
    config: Record<string, unknown>,
    replaceableKeys: Set<string>,
    input: Record<string, unknown>,
    validator?: unknown,
  ): void {
    if (!isObject(config)) {
      return;
    }
    const keys = Object.keys(config).filter(
      key => !(key in process.env) || replaceableKeys.has(key),
    );

    keys.forEach(key => {
      const value = config[key];
      // A name process.env can't hold as is (e.g. "A\0B", returned by a
      // "validate" function) would assign another variable
      if (!isEnvVariableName(key)) {
        return;
      }
      if (typeof value === 'string') {
        process.env[key] = value;
      } else if (typeof value === 'boolean' || typeof value === 'number') {
        process.env[key] = `${value}`;
      } else {
        return;
      }
      const written = process.env[key]!;
      this.loadedEnv.set(key, written);
      const original = input[key];
      if (typeof original === 'string' && original !== written) {
        this.convertedEnv.set(key, {
          value: written,
          input: original,
          validator,
        });
      } else if (original === undefined && validator) {
        this.convertedEnv.set(key, {
          value: written,
          input: undefined,
          validator,
        });
      } else {
        this.convertedEnv.delete(key);
      }
    });
  }

  private static mergePartial(
    host: Record<string, any>,
    item: Record<string, any>,
    provider: FactoryProvider,
  ): void {
    const factoryRef = provider.useFactory;
    const token = getRegistrationToken(factoryRef);
    mergeConfigObject(host, item, token);
  }
}
