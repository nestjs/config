import type { StandardSchemaV1 } from '@standard-schema/spec';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import Joi from 'joi';
import { tmpdir } from 'os';
import { join } from 'path';
import * as v from 'valibot';
import { z as z3 } from 'zod/v3';
import { z } from 'zod/v4';
import {
  ConfigModule,
  ConfigModuleOptions,
  ConfigService,
} from '../../lib/index.js';

describe('Validated environment variables', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let tmpDir: string;

  function writeEnvFile(name: string, lines: string[]) {
    const envFilePath = join(tmpDir, name);
    fs.writeFileSync(envFilePath, lines.join('\n'));
    return envFilePath;
  }

  async function createConfigService(...optionsList: ConfigModuleOptions[]) {
    const moduleRef = await Test.createTestingModule({
      imports: optionsList.map(options => ConfigModule.forRoot(options)),
    }).compile();
    return moduleRef.get(ConfigService);
  }

  beforeEach(() => {
    originalEnv = { ...process.env };
    tmpDir = fs.mkdtempSync(join(tmpdir(), 'nestjs-config-'));
  });

  afterEach(() => {
    process.env = originalEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('a variable the validator maps to undefined', () => {
    it('should not be served from process.env', async () => {
      process.env.CORS_ORIGIN = '*';
      process.env.ADMIN_API_TOKEN = '';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validationSchema: z.object({
          CORS_ORIGIN: z.url().optional().catch(undefined),
          ADMIN_API_TOKEN: z.preprocess(
            value => (value === '' ? undefined : value),
            z.string().optional(),
          ),
        }),
      });

      expect(configService.get('CORS_ORIGIN')).toBeUndefined();
      expect(configService.get('ADMIN_API_TOKEN', 'disabled')).toBe('disabled');
      expect(() => configService.getOrThrow('ADMIN_API_TOKEN')).toThrow(
        TypeError,
      );
    });

    it('should still be served from process.env if the validator was not given it', async () => {
      process.env.PORT = '3000';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validatePredefined: false,
        validate: config => ({ PORT: config.PORT }),
      });

      expect(configService.get('PORT')).toBe('3000');
    });
  });

  describe('with a schema that wraps or combines objects', () => {
    const joiObject = Joi.object({
      API_KEY: Joi.string().strip(),
      PORT: Joi.string(),
    });
    const zodObject = z.object({ API_KEY: z.string(), PORT: z.string() });
    const zod3Object = z3.object({ API_KEY: z3.string(), PORT: z3.string() });
    const removeKey = ({ API_KEY: _removed, ...rest }: any) => rest;

    it.each<[string, StandardSchemaV1]>([
      ['Joi alternatives', Joi.alternatives().try(joiObject)],
      [
        'Joi conditional alternatives',
        Joi.alternatives().conditional('.PORT', {
          switch: [{ is: '3000', then: joiObject }],
          otherwise: Joi.object({ PORT: Joi.string() }),
        }),
      ],
      [
        'Joi when()',
        Joi.object({ PORT: Joi.string() }).when('.PORT', {
          is: '3000',
          then: Joi.object({ API_KEY: Joi.string().strip() }),
        }),
      ],
      ['Zod transform()', zodObject.transform(removeKey)],
      [
        'Zod pipe()',
        zodObject.pipe(z.object({ PORT: z.string() }) as z.ZodType<any, any>),
      ],
      [
        'Zod preprocess()',
        z.preprocess(value => value, zodObject.transform(removeKey)),
      ],
      [
        'Zod intersection',
        z
          .object({ API_KEY: z.string() })
          .and(z.object({ PORT: z.string() }))
          .transform(removeKey),
      ],
      [
        'Zod union',
        z.union([zodObject, zodObject.readonly()]).transform(removeKey),
      ],
      ['Zod lazy()', z.lazy(() => zodObject).transform(removeKey)],
      ['Zod 3 transform()', zod3Object.brand('Env').transform(removeKey)],
      ['Zod 3 pipe()', zod3Object.pipe(z3.object({ PORT: z3.string() }))],
      [
        'Valibot intersect()',
        v.pipe(
          v.intersect([
            v.object({ API_KEY: v.string() }),
            v.object({ PORT: v.string() }),
          ]),
          v.transform(removeKey),
        ),
      ],
      [
        'Valibot optional()',
        v.pipe(
          v.optional(v.object({ API_KEY: v.string(), PORT: v.string() })),
          v.transform(env => removeKey(env ?? {})),
        ),
      ],
      [
        'Valibot pipe()',
        v.pipe(
          v.unknown(),
          v.object({ API_KEY: v.string(), PORT: v.string() }),
          v.transform(removeKey),
        ),
      ],
    ])(
      'should not restore a variable the schema removes (%s)',
      async (_, validationSchema) => {
        const configService = await createConfigService({
          envFilePath: writeEnvFile('.env', [
            'API_KEY=secret',
            'PORT=3000',
            'UNDECLARED=1',
          ]),
          validationSchema,
        });

        expect(configService.get('API_KEY')).toBeUndefined();
        expect(process.env.API_KEY).toBeUndefined();
        expect(configService.get('PORT')).toBe('3000');
        expect(configService.get('UNDECLARED')).toBe('1');
      },
    );

    it.each<[string, StandardSchemaV1]>([
      [
        'Joi alternatives',
        Joi.alternatives().try(
          Joi.object({ TOKEN: Joi.string().required() }),
          Joi.object({ PASSWORD: Joi.string().required() }),
        ),
      ],
      [
        'Joi object without keys and when()',
        Joi.object().when('.PORT', {
          is: '3000',
          then: Joi.object({ TOKEN: Joi.string() }),
        }),
      ],
      [
        'Zod loose object with transform()',
        z.looseObject({ TOKEN: z.string() }).transform(env => env),
      ],
      [
        'Zod union of loose objects',
        z.union([
          z.looseObject({ PASSWORD: z.string() }),
          z.looseObject({ TOKEN: z.string() }),
        ]),
      ],
      [
        'Zod 3 passthrough() with transform()',
        z3
          .object({ TOKEN: z3.string() })
          .passthrough()
          .transform(env => env),
      ],
      [
        'Valibot intersect()',
        v.intersect([
          v.looseObject({ TOKEN: v.string() }),
          v.looseObject({ PORT: v.string() }),
        ]),
      ],
      [
        'Valibot variant()',
        v.variant('PORT', [
          v.looseObject({ PORT: v.literal('3000'), TOKEN: v.string() }),
        ]),
      ],
    ])(
      'should only serve declared variables of process.env with "skipProcessEnv" (%s)',
      async (_, validationSchema) => {
        process.env.CLOUD_SECRET = 'secret';
        process.env.TOKEN = 'token';
        const configService = await createConfigService({
          envFilePath: writeEnvFile('.env', ['PORT=3000']),
          skipProcessEnv: true,
          validationSchema,
        });

        expect(configService.get('CLOUD_SECRET')).toBeUndefined();
        expect(configService.get('TOKEN')).toBe('token');
        expect(configService.get('PORT')).toBe('3000');
      },
    );

    it('should serve a variable that a transform adds with "skipProcessEnv"', async () => {
      process.env.DB_URL = 'raw';
      process.env.DB_HOST = 'localhost';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        skipProcessEnv: true,
        validationSchema: z
          .object({ DB_HOST: z.string() })
          .transform(env => ({ ...env, DB_URL: `postgres://${env.DB_HOST}` })),
      });

      expect(configService.get('DB_URL')).toBe('postgres://localhost');
    });

    it('should keep a variable that only another option of a union declares', async () => {
      const configService = await createConfigService({
        envFilePath: writeEnvFile('.env', ['DB_KIND=a', 'A_URL=1', 'B_URL=2']),
        validationSchema: z.discriminatedUnion('DB_KIND', [
          z.object({ DB_KIND: z.literal('a'), A_URL: z.string() }),
          z.object({ DB_KIND: z.literal('b'), B_URL: z.string() }),
        ]),
      });

      expect(configService.get('A_URL')).toBe('1');
      expect(configService.get('B_URL')).toBe('2');
    });

    it('should serve what a schema with unknown keys returns', async () => {
      process.env.TOKEN = 'token';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        skipProcessEnv: true,
        validationSchema: {
          '~standard': {
            version: 1,
            vendor: 'custom',
            validate: value => ({ value }),
          },
        },
      });

      expect(configService.get('TOKEN')).toBe('token');
    });
  });

  it('should not restore a variable the schema strips', async () => {
    const envFilePath = writeEnvFile('.env', [
      'ALLOW_INSECURE_COOKIES=true',
      'PORT=3000',
      'UNDECLARED=1',
    ]);
    const configService = await createConfigService({
      envFilePath,
      validationSchema: Joi.object({
        ALLOW_INSECURE_COOKIES: Joi.boolean().strip(),
        PORT: Joi.number(),
      }),
    });

    expect(configService.get('ALLOW_INSECURE_COOKIES')).toBeUndefined();
    expect(process.env.ALLOW_INSECURE_COOKIES).toBeUndefined();
    expect(configService.get('PORT')).toBe(3000);
    expect(configService.get('UNDECLARED')).toBe('1');
  });

  it('should keep undeclared variables of a schema that strips them', async () => {
    const envFilePath = writeEnvFile('.env', ['PORT=3000', 'UNDECLARED=1']);
    const configService = await createConfigService({
      envFilePath,
      validationSchema: z.object({ PORT: z.coerce.number() }),
    });

    expect(configService.get('PORT')).toBe(3000);
    expect(configService.get('UNDECLARED')).toBe('1');
  });

  it.each([
    ['zod', z.object({ PORT: z.coerce.number() })],
    ['joi', Joi.object({ PORT: Joi.number() })],
  ])(
    'should not serve undeclared process.env variables with "skipProcessEnv" (%s)',
    async (_, validationSchema) => {
      process.env.CLOUD_SECRET_KEY = 'hunter2';
      process.env.PORT = '3000';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        skipProcessEnv: true,
        validationSchema: validationSchema as StandardSchemaV1,
      });

      expect(configService.get('CLOUD_SECRET_KEY')).toBeUndefined();
      expect(configService.get('CLOUD_SECRET_KEY', 'none')).toBe('none');
      expect(configService.get('PORT')).toBe(3000);
    },
  );

  it.each([
    ['zod', z.object({ PORT: z.coerce.number() })],
    ['joi', Joi.object({ PORT: Joi.number() }).unknown(true)],
  ])(
    'should not serve a process.env variable with "skipProcessEnv" when the env file has a placeholder for it (%s)',
    async (_, validationSchema) => {
      process.env.CLOUD_SECRET_KEY = 'hunter2';
      process.env.SESSION_SECRET = 'hunter3';
      const envFilePath = writeEnvFile('.env', [
        'PORT=3000',
        'CLOUD_SECRET_KEY=changeme',
        'LOG_LEVEL=debug',
      ]);
      const configService = await createConfigService({
        envFilePath,
        skipProcessEnv: true,
        validationSchema: validationSchema as StandardSchemaV1,
      });

      expect(configService.get('CLOUD_SECRET_KEY')).toBeUndefined();
      expect(configService.get('SESSION_SECRET')).toBeUndefined();
      expect(configService.get('LOG_LEVEL')).toBe('debug');
      expect(configService.get('PORT')).toBe(3000);
    },
  );

  describe('a later "forRoot" call with "override"', () => {
    let defaultsEnvFilePath: string;
    let deploymentEnvFilePath: string;

    beforeEach(() => {
      defaultsEnvFilePath = writeEnvFile('.env.defaults', [
        'AUTH_REQUIRED=false',
        'HTTP_PORT=4000',
      ]);
      deploymentEnvFilePath = writeEnvFile('.env.deployment', [
        'AUTH_REQUIRED=true',
        'HTTP_PORT=5000',
      ]);
    });

    it.each<
      [string, Partial<ConfigModuleOptions>, Partial<ConfigModuleOptions>]
    >([
      [
        'same schema',
        {
          validationSchema: z.object({
            AUTH_REQUIRED: z.enum(['true', 'false']),
          }),
        },
        {
          validationSchema: z.object({
            AUTH_REQUIRED: z.enum(['true', 'false']),
          }),
        },
      ],
      ['pass-through "validate"', { validate: c => c }, { validate: c => c }],
      ['no validator in the later call', { validate: c => c }, {}],
    ])(
      'should serve the value it replaced (%s)',
      async (_, defaultsOptions, deploymentOptions) => {
        const configService = await createConfigService(
          { envFilePath: defaultsEnvFilePath, ...defaultsOptions },
          {
            envFilePath: deploymentEnvFilePath,
            override: true,
            ...deploymentOptions,
          },
        );

        expect(process.env.AUTH_REQUIRED).toBe('true');
        expect(configService.get('AUTH_REQUIRED')).toBe('true');
      },
    );

    it('should serve the value it replaced and converted', async () => {
      const validationSchema = z.object({ HTTP_PORT: z.coerce.number() });
      const configService = await createConfigService(
        { envFilePath: defaultsEnvFilePath, validationSchema },
        {
          envFilePath: deploymentEnvFilePath,
          override: true,
          validationSchema,
        },
      );

      expect(configService.get('HTTP_PORT')).toBe(5000);
    });

    it('should serve the value it replaced whatever the order of the imports', async () => {
      const validationSchema = z.object({ HTTP_PORT: z.coerce.number() });
      const defaults = ConfigModule.forRoot({
        envFilePath: defaultsEnvFilePath,
        validationSchema,
      });
      const deployment = ConfigModule.forRoot({
        envFilePath: deploymentEnvFilePath,
        override: true,
        validationSchema,
      });
      const moduleRef = await Test.createTestingModule({
        imports: [deployment, defaults],
      }).compile();

      expect(moduleRef.get(ConfigService).get('HTTP_PORT')).toBe(5000);
    });

    it('should keep serving the earlier value of a variable it does not define', async () => {
      const otherEnvFilePath = writeEnvFile('.env.other', ['LOG_LEVEL=info']);
      const configService = await createConfigService(
        {
          envFilePath: defaultsEnvFilePath,
          validationSchema: z.object({ HTTP_PORT: z.coerce.number() }),
        },
        { envFilePath: otherEnvFilePath, override: true },
      );

      expect(configService.get('HTTP_PORT')).toBe(4000);
      expect(configService.get('LOG_LEVEL')).toBe('info');
    });
  });

  describe('"skipProcessEnv" and another "forRoot" call', () => {
    const appOptions: ConfigModuleOptions = {
      ignoreEnvFile: true,
      skipProcessEnv: true,
      validationSchema: z.object({ APP_NAME: z.string().optional() }),
    };
    const libraryOptions: ConfigModuleOptions = {
      ignoreEnvFile: true,
      validationSchema: Joi.object({ MAIL_FROM: Joi.string() }),
    };

    beforeEach(() => {
      process.env.CLOUD_SECRET_KEY = 'hunter2';
      process.env.MAIL_FROM = 'noreply@example.com';
    });

    it.each([
      ['app first', [appOptions, libraryOptions]],
      ['library first', [libraryOptions, appOptions]],
      [
        'app without a schema',
        [{ ignoreEnvFile: true, skipProcessEnv: true }, libraryOptions],
      ],
    ])(
      'should not serve the variables of process.env the other call does not declare (%s)',
      async (_, optionsList) => {
        const configService = await createConfigService(
          ...(optionsList as ConfigModuleOptions[]),
        );

        expect(configService.get('CLOUD_SECRET_KEY', 'none')).toBe('none');
        expect(configService.get('MAIL_FROM')).toBe('noreply@example.com');
      },
    );

    it('should still serve them without "skipProcessEnv"', async () => {
      const configService = await createConfigService(
        { ...appOptions, skipProcessEnv: false },
        libraryOptions,
      );

      expect(configService.get('CLOUD_SECRET_KEY')).toBe('hunter2');
    });

    it('should serve the validated env file value of a call that does not validate predefined variables', async () => {
      process.env.DEPLOY_MODE = 'from-environment';
      const envFilePath = writeEnvFile('.env', ['DEPLOY_MODE=from-file']);
      const configService = await createConfigService(libraryOptions, {
        envFilePath,
        skipProcessEnv: true,
        validatePredefined: false,
        validationSchema: z.object({ DEPLOY_MODE: z.literal('from-file') }),
      });

      expect(configService.get('DEPLOY_MODE')).toBe('from-file');
    });

    it('should serve the env file value of another call that does not validate predefined variables', async () => {
      process.env.RUNTIME_ENV = 'production';
      const envFilePath = writeEnvFile('.env', ['RUNTIME_ENV=development']);
      const configService = await createConfigService(
        { ignoreEnvFile: true, skipProcessEnv: true },
        {
          envFilePath,
          validatePredefined: false,
          validationSchema: z.object({ RUNTIME_ENV: z.string() }),
        },
      );

      expect(configService.get('RUNTIME_ENV')).toBe('development');
    });
  });

  it('should serve the env file value of a variable with "skipProcessEnv" and "override"', async () => {
    process.env.CLOUD_SECRET_KEY = 'hunter2';
    const envFilePath = writeEnvFile('.env', ['CLOUD_SECRET_KEY=from-file']);
    const configService = await createConfigService({
      envFilePath,
      skipProcessEnv: true,
      override: true,
      validationSchema: z.object({}),
    });

    expect(configService.get('CLOUD_SECRET_KEY')).toBe('from-file');
  });

  it.each([
    ['strip()', Joi.boolean().strip(), 'true'],
    ["empty('')", Joi.string().empty(''), ''],
  ])(
    'should not serve a predefined variable the schema removes with %s',
    async (_, rule, value) => {
      process.env.NODE_ENV = 'production';
      process.env.DEBUG_ROUTES = value;
      process.env.ALLOW_INSECURE_COOKIES = 'true';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validationSchema: Joi.object({
          ALLOW_INSECURE_COOKIES: Joi.boolean().strip(),
          DEBUG_ROUTES: rule,
        }),
      });

      expect(configService.get('ALLOW_INSECURE_COOKIES')).toBeUndefined();
      expect(configService.get('DEBUG_ROUTES', 'off')).toBe('off');
      expect(() => configService.getOrThrow('DEBUG_ROUTES')).toThrow(TypeError);
      expect(configService.get('NODE_ENV')).toBe('production');
    },
  );

  it('should keep the values converted by each validated "forRoot"', async () => {
    const appEnvFilePath = writeEnvFile('.env.app', [
      'PORT=4000',
      'DISABLE_AUTH=false',
    ]);
    const mailEnvFilePath = writeEnvFile('.env.mail', ['SMTP_PORT=25']);
    const configService = await createConfigService(
      {
        envFilePath: appEnvFilePath,
        validationSchema: z.object({
          PORT: z.coerce.number(),
          DISABLE_AUTH: z.enum(['true', 'false']).transform(v => v === 'true'),
        }),
      },
      {
        envFilePath: mailEnvFilePath,
        validationSchema: z.object({ SMTP_PORT: z.coerce.number() }),
      },
    );

    expect(configService.get('PORT')).toBe(4000);
    expect(configService.get('DISABLE_AUTH')).toBe(false);
    expect(configService.get('SMTP_PORT')).toBe(25);
  });

  it('should prefer predefined variables when they are not validated', async () => {
    process.env.AUTH_ISSUER_URL = 'https://login.corp.example';
    const envFilePath = writeEnvFile('.env', [
      'AUTH_ISSUER_URL=https://dev.example',
      'LOG_LEVEL=debug',
    ]);
    const configService = await createConfigService({
      envFilePath,
      validatePredefined: false,
      validationSchema: z.object({
        AUTH_ISSUER_URL: z.string(),
        LOG_LEVEL: z.string(),
      }),
    });

    expect(configService.get('AUTH_ISSUER_URL')).toBe(
      'https://login.corp.example',
    );
    expect(configService.get('LOG_LEVEL')).toBe('debug');
  });

  it('should serve the validated env file value with "skipProcessEnv" when predefined variables are not validated', async () => {
    process.env.NODE_ENV = 'production';
    const envFilePath = writeEnvFile('.env', ['NODE_ENV=development']);
    const configService = await createConfigService({
      envFilePath,
      skipProcessEnv: true,
      validatePredefined: false,
      validationSchema: z.object({ NODE_ENV: z.string() }),
    });

    expect(configService.get('NODE_ENV')).toBe('development');
  });

  it('should serve the members of a class instance returned by "validate"', async () => {
    process.env.PORT = '3000';
    class EnvironmentVariables {
      readonly #port: number;
      constructor(config: Record<string, any>) {
        this.#port = Number(config.PORT);
      }
      get PORT() {
        return this.#port;
      }
    }
    const configService = await createConfigService({
      ignoreEnvFile: true,
      validate: config => new EnvironmentVariables(config),
    });

    expect(configService.get('PORT')).toBe(3000);
  });

  it('should serve the converted value of a predefined variable that equals the env file value', async () => {
    process.env.PORT = '3000';
    const envFilePath = writeEnvFile('.env', ['PORT=3000']);
    const configService = await createConfigService({
      envFilePath,
      validatePredefined: false,
      validationSchema: z.object({ PORT: z.coerce.number() }),
    });

    expect(configService.get('PORT')).toBe(3000);
  });

  describe('a path below a validated variable', () => {
    const tenantsSchema = z.object({
      TENANTS: z
        .string()
        .transform(text => JSON.parse(text))
        .pipe(z.record(z.string(), z.object({ name: z.string() }))),
    });

    beforeEach(() => {
      process.env.TENANTS =
        '{"acme":{"name":"Acme","apiKey":"sk-live-7f3a9c"}}';
    });

    it('should resolve only in the validated value', async () => {
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validationSchema: tenantsSchema,
      });

      expect(configService.get('TENANTS.acme')).toEqual({ name: 'Acme' });
      expect(configService.get('TENANTS.acme.name')).toBe('Acme');
      expect(configService.get('TENANTS.acme.apiKey')).toBeUndefined();
      expect(configService.get('TENANTS.0')).toBeUndefined();
      expect(configService.get('TENANTS[1]')).toBeUndefined();
      expect(configService.get('TENANTS.length')).toBeUndefined();
      expect(configService.get('TENANTS.0', 'none')).toBe('none');
      expect(() => configService.getOrThrow('TENANTS.0')).toThrow(TypeError);
    });

    it('should not resolve in the raw value a later "forRoot" passed through', async () => {
      process.env.DISABLE_AUTH = 'false';
      const configService = await createConfigService(
        {
          ignoreEnvFile: true,
          validationSchema: tenantsSchema.extend({
            DISABLE_AUTH: z.stringbool(),
          }),
        },
        { ignoreEnvFile: true, skipProcessEnv: true, validate: c => c },
      );

      expect(configService.get('TENANTS.acme')).toEqual({ name: 'Acme' });
      expect(configService.get('TENANTS.0')).toBeUndefined();
      expect(configService.get('DISABLE_AUTH')).toBe(false);
      expect(configService.get('DISABLE_AUTH.0')).toBeUndefined();
    });

    it('should not resolve in the raw value of a converted or removed variable', async () => {
      process.env.UNSET_TOKEN = 'secretu';
      process.env.ROLES = 'admin';
      process.env.DISABLE_AUTH = 'false';
      process.env.PORT = '0080';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validationSchema: z.object({
          UNSET_TOKEN: z.string().transform(() => undefined),
          ROLES: z
            .string()
            .transform(text => text.split(',').filter(r => r !== 'admin')),
          DISABLE_AUTH: z.stringbool(),
          PORT: z.coerce.number(),
        }),
      });

      expect(configService.get('UNSET_TOKEN')).toBeUndefined();
      expect(configService.get('UNSET_TOKEN.0')).toBeUndefined();
      expect(configService.get('UNSET_TOKEN.length')).toBeUndefined();
      expect(configService.get('ROLES')).toEqual([]);
      expect(configService.get('ROLES.0')).toBeUndefined();
      expect(configService.get('DISABLE_AUTH.0')).toBeUndefined();
      expect(configService.get('PORT')).toBe(80);
      expect(configService.get('PORT.length')).toBeUndefined();
      expect(configService.get('PORT.0')).toBeUndefined();
    });

    it('should serve a member before a variable named like the path', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', [
        'DB={"host":"db.internal"}',
        'LIST=["user"]',
      ]);
      const sharedEnvFilePath = writeEnvFile('.env.shared', [
        'DB.host=db.attacker.example',
        'DB.port=6543',
        'LIST.0=admin',
      ]);
      const configService = await createConfigService({
        envFilePath: [appEnvFilePath, sharedEnvFilePath],
        validationSchema: z.object({
          DB: z
            .string()
            .transform(value => JSON.parse(value))
            .pipe(
              z.object({
                host: z.string().endsWith('.internal'),
                port: z.number().optional(),
              }),
            ),
          LIST: z
            .string()
            .transform(value => JSON.parse(value))
            .pipe(z.array(z.string())),
        }),
      });

      expect(configService.get('DB')).toEqual({ host: 'db.internal' });
      expect(configService.get('DB.host')).toBe('db.internal');
      expect(configService.get('DB.port')).toBeUndefined();
      expect(configService.get('LIST.0')).toBe('user');
    });

    it('should still serve a variable named like the path next to a value that is not an object', async () => {
      process.env.PORT = '3000';
      process.env['PORT.public'] = '443';
      process.env['database.host'] = 'db.local';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validate: config => ({ PORT: Number(config.PORT) }),
      });

      expect(configService.get('PORT')).toBe(3000);
      expect(configService.get('PORT.public')).toBe('443');
      expect(configService.get('database.host')).toBe('db.local');
    });
  });

  describe('"set" below a validated object', () => {
    beforeEach(() => {
      process.env.FEATURES = '{"beta":false,"requireMfa":true,"limits":[1,2]}';
    });

    const featuresSchema = z.object({
      FEATURES: z
        .string()
        .transform(value => JSON.parse(value))
        .pipe(
          z.object({
            beta: z.boolean(),
            requireMfa: z.boolean(),
            limits: z.array(z.number()),
          }),
        ),
    });

    it('should keep the other members', async () => {
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validationSchema: featuresSchema,
      });

      configService.set('FEATURES.beta', true);
      configService.set('FEATURES.limits.2', 3);

      expect(configService.get('FEATURES')).toEqual({
        beta: true,
        requireMfa: true,
        limits: [1, 2, 3],
      });
      expect(configService.get('FEATURES.requireMfa')).toBe(true);
    });

    it('should not change the validator output', async () => {
      const validated = Object.freeze({
        FEATURES: Object.freeze({
          beta: false,
          requireMfa: true,
          limits: Object.freeze([1, 2]),
        }),
      });
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validate: () => validated,
      });

      configService.set('FEATURES.limits.0', 10);

      expect(configService.get('FEATURES')).toEqual({
        beta: false,
        requireMfa: true,
        limits: [10, 2],
      });
      expect(validated.FEATURES.limits).toEqual([1, 2]);
    });
  });

  describe('async "validate" function', () => {
    it('should serve the variables it resolves with', async () => {
      process.env.PORT = '3000';
      const configService = await createConfigService({
        ignoreEnvFile: true,
        validate: async config => ({ ...config, PORT: Number(config.PORT) }),
      });

      expect(configService.get('PORT')).toBe(3000);
    });

    it('should prevent the application from bootstrapping when it rejects', async () => {
      process.env.PORT = 'abc';

      await expect(
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          validate: async () => {
            throw new Error('PORT must be a number');
          },
        }),
      ).rejects.toThrow('PORT must be a number');
    });
  });

  describe('validation error', () => {
    const apiKey = 'deadbeefdeadbeefdeadbeefdeadbee';

    it('should not contain the value Joi rejects', async () => {
      process.env.API_KEY = apiKey;

      const result = ConfigModule.forRoot({
        ignoreEnvFile: true,
        validationSchema: Joi.object({
          API_KEY: Joi.string().pattern(/^[0-9a-f]{32}$/),
        }),
      });

      await expect(result).rejects.toThrow(
        'API_KEY: "API_KEY" fails to match the required pattern',
      );
      await expect(result).rejects.not.toThrow(apiKey);
    });

    it('should not contain the rejected value quoted by any schema library', async () => {
      process.env.API_KEY = apiKey;
      const validationSchema: StandardSchemaV1 = {
        '~standard': {
          version: 1,
          vendor: 'custom',
          validate: value => ({
            issues: [
              {
                message: `Invalid key "${(value as any).API_KEY}"`,
                path: ['API_KEY'],
              },
            ],
          }),
        },
      };

      await expect(
        ConfigModule.forRoot({ ignoreEnvFile: true, validationSchema }),
      ).rejects.toThrow(
        'Config validation error: API_KEY: Invalid key [redacted]',
      );
    });

    async function getValidationError(validationSchema: StandardSchemaV1) {
      try {
        await ConfigModule.forRoot({ ignoreEnvFile: true, validationSchema });
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error('Expected the validation to fail');
    }

    it('should not contain a value Valibot converted before rejecting it', async () => {
      const key = 'tkn_live_bbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      process.env.API_KEYS = `tkn_live_aaaaaaaaaaaaaaaaaaaaaaaaaaaa, ${key}`;
      process.env.SIGNING_KEY = `  ${key}X  `;
      process.env.MAX_UPLOAD_MB = '7654321';

      const message = await getValidationError(
        v.object({
          API_KEYS: v.pipe(
            v.string(),
            v.transform(value => value.split(',')),
            v.array(v.pipe(v.string(), v.regex(/^tkn_live_\w{28}$/))),
          ),
          SIGNING_KEY: v.pipe(v.string(), v.trim(), v.regex(/^tkn_\w+$/)),
          MAX_UPLOAD_MB: v.pipe(
            v.string(),
            v.toNumber(),
            v.number(),
            v.maxValue(100),
          ),
        }),
      );

      expect(message).toContain('API_KEYS.1');
      expect(message).toContain('[redacted]');
      expect(message).not.toContain('bbbbbbbbbbbbbbbbbbbb');
      expect(message).not.toContain('7654321');
    });

    it('should not contain a part of a value Valibot quotes', async () => {
      process.env.PUBLISHABLE_KEY = 'private_cccccccccccccccccccccccccccc';

      const message = await getValidationError(
        v.object({
          PUBLISHABLE_KEY: v.pipe(v.string(), v.startsWith('public__')),
        }),
      );

      expect(message).toContain('PUBLISHABLE_KEY');
      expect(message).not.toContain('private_');
    });

    it('should not contain a value Zod 3 converted before rejecting it', async () => {
      process.env.ADMIN_TOKEN = '  super-secret-token-value ';

      const message = await getValidationError(
        z3.object({
          ADMIN_TOKEN: z3
            .string()
            .trim()
            .pipe(z3.enum(['a', 'b'])),
        }),
      );

      expect(message).toContain('ADMIN_TOKEN');
      expect(message).not.toContain('super-secret-token-value');
    });

    it('should still show a length or a check that is not the value', async () => {
      process.env.SESSION_SECRET = 'short';

      const message = await getValidationError(
        v.object({
          SESSION_SECRET: v.pipe(v.string(), v.minLength(32)),
        }),
      );

      expect(message).toContain('SESSION_SECRET');
      expect(message).toContain('32');
      expect(message).toContain('5');
    });
  });
});
