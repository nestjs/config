import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setTimeout as delay } from 'timers/promises';
import { z } from 'zod/v4';
import {
  ConfigModule,
  ConfigModuleOptions,
  ConfigService,
} from '../../lib/index.js';

describe('"override" and the variables its env file does not define', () => {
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

  it('should keep them predefined for a later "forRoot" call', async () => {
    process.env.AUTH_ISSUER = 'https://login.operator.example';
    const mailEnvFilePath = writeEnvFile('.env.mail', ['MAIL_HOST=smtp']);
    const sharedEnvFilePath = writeEnvFile('.env.shared', [
      'AUTH_ISSUER=https://login.shared.example',
    ]);
    const configService = await createConfigService(
      { envFilePath: mailEnvFilePath, override: true },
      {
        envFilePath: sharedEnvFilePath,
        validatePredefined: false,
        validate: config => config,
      },
    );

    expect(configService.get('AUTH_ISSUER')).toBe(
      'https://login.operator.example',
    );
    expect(process.env.AUTH_ISSUER).toBe('https://login.operator.example');
    expect(configService.get('MAIL_HOST')).toBe('smtp');
  });

  it('should not replace them with a default of the validator', async () => {
    process.env.MAX_RETRIES = '5';
    const envFilePath = writeEnvFile('.env', ['LOG_LEVEL=debug']);
    const configService = await createConfigService({
      envFilePath,
      override: true,
      validatePredefined: false,
      validationSchema: z.object({
        LOG_LEVEL: z.string(),
        MAX_RETRIES: z.coerce.number().default(3),
      }),
    });

    expect(process.env.MAX_RETRIES).toBe('5');
    expect(configService.get('MAX_RETRIES')).toBe('5');
    expect(configService.get('LOG_LEVEL')).toBe('debug');
  });

  it('should not write back a value it read before awaiting the validator', async () => {
    process.env.MAIL_HOST = 'smtp.old.example';
    const appEnvFilePath = writeEnvFile('.env.app', ['APP_NAME=app']);

    const app = ConfigModule.forRoot({
      envFilePath: appEnvFilePath,
      override: true,
      validate: async config => {
        await delay(10);
        return config;
      },
    });
    // e.g. a library that loads its own env file in the meantime
    process.env.MAIL_HOST = 'smtp.new.example';
    await app;

    expect(process.env.MAIL_HOST).toBe('smtp.new.example');
    expect(process.env.APP_NAME).toBe('app');
  });

  it('should still replace the variables its env file defines', async () => {
    process.env.LOG_LEVEL = 'info';
    const envFilePath = writeEnvFile('.env', ['LOG_LEVEL=debug']);
    const configService = await createConfigService({
      envFilePath,
      override: true,
      validationSchema: z.object({ LOG_LEVEL: z.enum(['debug', 'info']) }),
    });

    expect(process.env.LOG_LEVEL).toBe('debug');
    expect(configService.get('LOG_LEVEL')).toBe('debug');
  });
});
