import { Inject, Injectable, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import Joi from 'joi';
import { tmpdir } from 'os';
import { join } from 'path';
import { setTimeout as delay } from 'timers/promises';
import { z } from 'zod/v4';
import {
  ConditionalModule,
  ConfigModule,
  ConfigService,
  registerAs,
} from '../../lib/index.js';

const JWT_SECRET = 'JWT_SECRET';

describe('Load order', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let tmpDir: string;
  let envFilePath: string;

  beforeEach(() => {
    originalEnv = { ...process.env };
    tmpDir = fs.mkdtempSync(join(tmpdir(), 'nestjs-config-'));
    envFilePath = join(tmpDir, '.env');
    fs.writeFileSync(
      envFilePath,
      ['JWT_SECRET=from-env-file', 'ENABLE_DEBUG=false'].join('\n'),
    );
  });

  afterEach(() => {
    process.env = originalEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const loadSecrets = async () => {
    await delay(20);
    return { JWT_SECRET: 'from-secret-store' };
  };

  it('should provide ConfigService to a plain "ConfigModule" import once async "load" factories are merged', async () => {
    @Module({
      imports: [ConfigModule],
      providers: [
        {
          provide: JWT_SECRET,
          useFactory: (configService: ConfigService) =>
            configService.get('JWT_SECRET'),
          inject: [ConfigService],
        },
      ],
      exports: [JWT_SECRET],
    })
    class AuthModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ envFilePath, load: [loadSecrets] }),
        AuthModule,
      ],
    }).compile();

    expect(moduleRef.get(JWT_SECRET)).toBe('from-secret-store');
  });

  it('should provide ConfigService of "forFeature" once its async factory is merged', async () => {
    const authConfig = registerAs('auth', async () => {
      await delay(20);
      return { secret: 'from-secret-store' };
    });

    @Injectable()
    class AuthService {
      readonly secret: string | undefined;
      constructor(@Inject(ConfigService) configService: ConfigService) {
        this.secret = configService.get('auth.secret');
      }
    }

    @Module({
      imports: [ConfigModule.forFeature(authConfig)],
      providers: [AuthService],
    })
    class AuthModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ envFilePath }), AuthModule],
    }).compile();

    expect(moduleRef.get(AuthService).secret).toBe('from-secret-store');
  });

  it('should provide ConfigService to a plain "ConfigModule" import without "forRoot"', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule],
    }).compile();

    expect(moduleRef.get(ConfigService)).toBeInstanceOf(ConfigService);
  });

  it('should evaluate "registerWhen" after every "forRoot" has loaded its env file', async () => {
    @Injectable()
    class DebugService {}

    @Module({ providers: [DebugService], exports: [DebugService] })
    class DebugModule {}

    @Module({ imports: [ConfigModule.forRoot({ ignoreEnvFile: true })] })
    class LibraryModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConditionalModule.registerWhen(DebugModule, 'ENABLE_DEBUG', {
          debug: false,
        }),
        ConfigModule.forRoot({
          envFilePath,
          validationSchema: Joi.object({ ENABLE_DEBUG: Joi.boolean() }),
        }),
        LibraryModule,
      ],
    }).compile();

    expect(process.env.ENABLE_DEBUG).toBe('false');
    expect(() => moduleRef.get(DebugService)).toThrow();
  });

  it('should not make "registerWhen" wait for slow "load" factories', async () => {
    @Injectable()
    class DebugService {}

    @Module({ providers: [DebugService], exports: [DebugService] })
    class DebugModule {}

    const uncaughtErrors: unknown[] = [];
    const onUncaughtException = (error: unknown) => uncaughtErrors.push(error);
    process.prependListener('uncaughtException', onUncaughtException);
    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConditionalModule.registerWhen(DebugModule, 'ENABLE_DEBUG', {
            timeout: 50,
            debug: false,
          }),
          ConfigModule.forRoot({
            envFilePath,
            // e.g. a factory imported dynamically
            load: [delay(150).then(() => () => ({}))],
          }),
        ],
      }).compile();

      expect(() => moduleRef.get(DebugService)).toThrow();
      expect(uncaughtErrors).toEqual([]);
    } finally {
      process.removeListener('uncaughtException', onUncaughtException);
    }
  });

  describe('"forRoot" calls made one after another', () => {
    function writeEnvFile(name: string, lines: string[]) {
      const filePath = join(tmpDir, name);
      fs.writeFileSync(filePath, lines.join('\n'));
      return filePath;
    }

    it('should not let a later call write process.env before a validated earlier one', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['SESSION_MODE=strict']);
      const pluginEnvFilePath = writeEnvFile('.env.plugin', [
        'SESSION_MODE=off',
      ]);

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: appEnvFilePath,
            validationSchema: z.object({
              SESSION_MODE: z.enum(['strict', 'lax']),
            }),
          }),
          ConfigModule.forRoot({ envFilePath: pluginEnvFilePath }),
        ],
      }).compile();

      expect(process.env.SESSION_MODE).toBe('strict');
      expect(moduleRef.get(ConfigService).get('SESSION_MODE')).toBe('strict');
    });

    it('should load a later call after an earlier one that awaits its validator', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['SESSION_MODE=strict']);
      const pluginEnvFilePath = writeEnvFile('.env.plugin', [
        'SESSION_MODE=off',
      ]);

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: appEnvFilePath,
            validate: async config => {
              await delay(5);
              if (!['strict', 'lax'].includes(config.SESSION_MODE)) {
                throw new Error('SESSION_MODE must be "strict" or "lax"');
              }
              return config;
            },
          }),
          ConfigModule.forRoot({ envFilePath: pluginEnvFilePath }),
        ],
      }).compile();

      expect(process.env.SESSION_MODE).toBe('strict');
      expect(moduleRef.get(ConfigService).get('SESSION_MODE')).toBe('strict');
    });

    it('should not let a later validated call replace what an earlier one validated', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['MAX_UPLOAD_MB=5']);
      const pluginEnvFilePath = writeEnvFile('.env.plugin', [
        'MAX_UPLOAD_MB=100000',
      ]);

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: appEnvFilePath,
            validationSchema: z.object({
              MAX_UPLOAD_MB: z.coerce.number().max(10),
            }),
          }),
          ConfigModule.forRoot({
            envFilePath: pluginEnvFilePath,
            validate: async config => ({
              ...config,
              MAX_UPLOAD_MB: Number(config.MAX_UPLOAD_MB),
            }),
          }),
        ],
      }).compile();

      expect(process.env.MAX_UPLOAD_MB).toBe('5');
      expect(moduleRef.get(ConfigService).get('MAX_UPLOAD_MB')).toBe(5);
    });

    it('should still assign the variables of a call to process.env at once unless it waits for a validator', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['APP_NAME=app']);
      const libraryEnvFilePath = writeEnvFile('.env.library', [
        'LIBRARY_NAME=library',
      ]);

      void ConfigModule.forRoot({ envFilePath: appEnvFilePath });
      expect(process.env.APP_NAME).toBe('app');

      void ConfigModule.forRoot({
        envFilePath: libraryEnvFilePath,
        validate: config => config,
      });
      expect(process.env.LIBRARY_NAME).toBe('library');
      await ConfigModule.envVariablesLoaded;
    });

    it('should validate a variable an earlier call converted from its raw value again', async () => {
      const sharedEnvFilePath = writeEnvFile('.env.shared', [
        'AUTH_ON=1',
        'PREFIX=/api',
      ]);
      const validationSchema = z.object({
        AUTH_ON: z.string().transform(value => value === '1'),
        PREFIX: z.string().transform(value => `${value}/v1`),
      });

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: sharedEnvFilePath,
            validationSchema,
          }),
          ConfigModule.forRoot({
            envFilePath: sharedEnvFilePath,
            validate: async config => validationSchema.parse(config),
          }),
        ],
      }).compile();
      const configService = moduleRef.get(ConfigService);

      expect(configService.get('AUTH_ON')).toBe(true);
      expect(configService.get('PREFIX')).toBe('/api/v1');
      expect(process.env.PREFIX).toBe('/api/v1');
    });

    it('should validate the raw values again when the app is bootstrapped again', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['FEATURE_ON=1']);
      const createApp = () =>
        Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              envFilePath: appEnvFilePath,
              validationSchema: z.object({
                FEATURE_ON: z.string().transform(value => value === '1'),
              }),
            }),
          ],
        }).compile();

      const first = await createApp();
      const second = await createApp();

      expect(first.get(ConfigService).get('FEATURE_ON')).toBe(true);
      expect(second.get(ConfigService).get('FEATURE_ON')).toBe(true);
    });

    it('should not give a later validator the value an earlier one replaced', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['MAX_BODY_MB=100000']);

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: appEnvFilePath,
            validate: config => ({
              ...config,
              MAX_BODY_MB: Math.min(Number(config.MAX_BODY_MB), 100),
            }),
          }),
          ConfigModule.forRoot({
            ignoreEnvFile: true,
            validate: config => ({
              ...config,
              MAX_BODY_MB: Number(config.MAX_BODY_MB),
            }),
          }),
        ],
      }).compile();

      expect(process.env.MAX_BODY_MB).toBe('100');
      expect(moduleRef.get(ConfigService).get('MAX_BODY_MB')).toBe(100);
    });

    it('should let the same validator add its default again', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['OTHER_SETTING=x']);
      const validationSchema = z.object({
        DEBUG_ON: z.coerce.boolean().default(false),
      });
      const createApp = () =>
        Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({
              envFilePath: appEnvFilePath,
              validationSchema,
            }),
          ],
        }).compile();

      const first = await createApp();
      const second = await createApp();

      expect(first.get(ConfigService).get('DEBUG_ON')).toBe(false);
      expect(second.get(ConfigService).get('DEBUG_ON')).toBe(false);
      expect(process.env.DEBUG_ON).toBe('false');
    });

    it('should not use the raw value once the variable is changed', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['MODE_ON=1']);
      const validationSchema = z.object({
        MODE_ON: z.string().transform(value => value === '1' || value === 'on'),
      });
      await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: appEnvFilePath,
            validationSchema,
          }),
        ],
      }).compile();
      process.env.MODE_ON = 'off';

      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: appEnvFilePath,
            validationSchema,
          }),
        ],
      }).compile();

      expect(moduleRef.get(ConfigService).get('MODE_ON')).toBe(false);
    });

    it('should load a later call when an earlier one fails validation', async () => {
      const appEnvFilePath = writeEnvFile('.env.app', ['PORT=abc']);
      const libraryEnvFilePath = writeEnvFile('.env.library', [
        'LIBRARY_NAME=library',
      ]);

      const failing = ConfigModule.forRoot({
        envFilePath: appEnvFilePath,
        validate: async () => {
          throw new Error('PORT must be a number');
        },
      });
      const loading = ConfigModule.forRoot({
        envFilePath: libraryEnvFilePath,
      });

      await expect(failing).rejects.toThrow('PORT must be a number');
      await loading;
      expect(process.env.LIBRARY_NAME).toBe('library');
      expect(process.env.PORT).toBeUndefined();
    });
  });
});
