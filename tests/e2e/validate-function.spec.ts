import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { ConfigModule, ConfigService } from '../../lib/index.js';
import { AppModule } from '../src/app.module.js';

const envValidFilePath = fileURLToPath(new URL('.env.valid', import.meta.url));

describe('Schema validation', () => {
  let app: INestApplication;
  const errorMessage = 'Validation error';
  const validate = (config: Record<string, any>) => {
    if (!('PORT' in config && 'DATABASE_NAME' in config)) {
      throw new Error(errorMessage);
    }
    return {};
  };

  it(`should prevent application from bootstrapping if error is thrown due to loaded env variables`, async () => {
    let hasThrown = false;
    try {
      const module = await Test.createTestingModule({
        imports: [AppModule.withValidateFunction(validate)],
      }).compile();

      app = module.createNestApplication();
      await app.init();
    } catch (err) {
      hasThrown = true;
      expect(err.message).toEqual(errorMessage);
    }
    expect(hasThrown).toBe(true);
  });

  it(`should prevent application from bootstrapping if error is thrown even when ignoreEnvFile is true`, async () => {
    let hasThrown = false;
    try {
      const module = await Test.createTestingModule({
        imports: [AppModule.withValidateFunction(validate, undefined, true)],
      }).compile();

      app = module.createNestApplication();
      await app.init();
    } catch (err) {
      hasThrown = true;
      expect(err.message).toEqual(errorMessage);
    }
    expect(hasThrown).toBe(true);
  });

  it(`should load env variables if everything is ok`, async () => {
    let hasThrown = false;
    const module = await Test.createTestingModule({
      imports: [
        AppModule.withValidateFunction(validate, envValidFilePath),
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();

    const configService = app.get(ConfigService);
    expect(typeof configService.get('PORT')).not.toBe(undefined);
    expect(typeof configService.get('DATABASE_NAME')).not.toBe(undefined);
  });

  it(`should parse loaded env variables`, async () => {
    const validateAndTransform = (config: Record<string, any>) => {
      return {
        PORT: Number(config.PORT),
        DATABASE_NAME: config.DATABASE_NAME,
      };
    };
    const module = await Test.createTestingModule({
      imports: [
        AppModule.withValidateFunction(
          validateAndTransform,
          envValidFilePath,
        ),
      ],
    }).compile();

    app = module.createNestApplication();
    await app.init();

    const configService = app.get(ConfigService);
    expect(typeof configService.get('PORT')).toEqual('number');
  });

  it(`should refuse a "validate" function combined with a "validationSchema"`, async () => {
    const schemaRef = z.object({ SESSION_TTL: z.coerce.number().max(86400) });
    delete process.env.SESSION_TTL;

    await expect(
      ConfigModule.forRoot({
        ignoreEnvFile: true,
        validationSchema: schemaRef,
        validate: config => config,
      }),
    ).rejects.toThrow(
      'The "validate" and "validationSchema" options of "ConfigModule.forRoot()" cannot be used together',
    );
    expect(process.env.SESSION_TTL).toBeUndefined();
  });
});
