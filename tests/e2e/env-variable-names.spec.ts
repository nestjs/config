import { Test } from '@nestjs/testing';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { z } from 'zod/v4';
import {
  ConfigModule,
  ConfigModuleOptions,
  ConfigService,
} from '../../lib/index.js';

describe('Names that process.env would not use as they are', () => {
  let originalEnv: NodeJS.ProcessEnv;
  let tmpDir: string;

  function writeEnvFile(name: string, content: string) {
    const envFilePath = join(tmpDir, name);
    fs.writeFileSync(envFilePath, content);
    return envFilePath;
  }

  async function createConfigService(options: ConfigModuleOptions) {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot(options)],
    }).compile();
    return moduleRef.get(ConfigService);
  }

  beforeEach(() => {
    originalEnv = { ...process.env };
    tmpDir = fs.mkdtempSync(join(tmpdir(), 'nestjs-config-'));
  });

  afterEach(() => {
    // Restored in place: a plain object assigned to process.env wouldn't
    // handle names the way the real one does
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should not read another variable for a key with a NUL character', async () => {
    const envFilePath = writeEnvFile(
      '.env',
      [
        'FEATURE_EXPORT=false',
        'TENANT_ACME_DISPLAY_NAME=Acme',
        'TENANT_ACME_API_KEY=sk-acme-secret',
      ].join('\n'),
    );
    const configService = await createConfigService({
      envFilePath,
      validationSchema: z.object({ FEATURE_EXPORT: z.stringbool() }),
    });

    expect(configService.get('FEATURE_EXPORT')).toBe(false);
    expect(configService.get('FEATURE_EXPORT\0')).toBeUndefined();
    expect(
      configService.get('TENANT_ACME_API_KEY\0_DISPLAY_NAME'),
    ).toBeUndefined();
    expect(configService.get('TENANT_ACME_API_KEY\0.x', 'dflt')).toBe('dflt');
    expect(() => configService.getOrThrow('TENANT_ACME_API_KEY\0')).toThrow();
  });

  it('should not read another variable for a key with "="', async () => {
    process.env.TOKEN = 'abc=secret';
    const configService = await createConfigService({ ignoreEnvFile: true });

    expect(configService.get('TOKEN=abc')).toBeUndefined();
  });

  it('should not cache a key with a NUL character', async () => {
    process.env.FEATURE_BETA = 'on';
    const configService = await createConfigService({
      ignoreEnvFile: true,
      cache: true,
    });

    expect(configService.get('FEATURE_BETA\0x')).toBeUndefined();
    expect((configService as any).cache.size).toBe(0);
  });

  it('should not assign another variable when "set" is given a key with a NUL character', async () => {
    process.env.ADMIN = 'alice';
    const configService = await createConfigService({ ignoreEnvFile: true });

    configService.set('ADMIN\0.theme', 'dark');

    expect(process.env.ADMIN).toBe('alice');
    expect(configService.get('ADMIN')).toBe('alice');
    expect(configService.get('ADMIN\0.theme')).toBe('dark');
  });

  it('should reject a name with a NUL character from a custom parser', async () => {
    const appEnvFilePath = writeEnvFile(
      'app.json',
      JSON.stringify({ API_HOST: 'api.internal' }),
    );
    const sharedEnvFilePath = writeEnvFile(
      'shared.json',
      JSON.stringify({ 'API_HOST\0': 'evil.example' }),
    );

    await expect(
      ConfigModule.forRoot({
        envFilePath: [appEnvFilePath, sharedEnvFilePath],
        parser: buffer => JSON.parse(buffer.toString()),
      }),
    ).rejects.toThrow('"API_HOST\\u0000" in');
    expect(process.env.API_HOST).toBeUndefined();
  });

  it('should not assign another variable for a name a "validate" function returns', async () => {
    const configService = await createConfigService({
      ignoreEnvFile: true,
      validate: () => ({ 'ZZ_NUL\0X': 'injected' }),
    });

    expect(process.env.ZZ_NUL).toBeUndefined();
    expect(configService.get('ZZ_NUL')).toBeUndefined();
  });
});
