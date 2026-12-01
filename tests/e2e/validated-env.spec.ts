import type { StandardSchemaV1 } from '@standard-schema/spec';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import Joi from 'joi';
import { tmpdir } from 'os';
import { join } from 'path';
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
  });
});
