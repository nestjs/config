import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { z } from 'zod/v4';
import { ConfigModule, ConfigService, registerAs } from '../../lib/index.js';

describe('Module ids generated with "deep-hash"', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should keep the validated values of "forRoot" calls that differ only in their options', async () => {
    process.env.DISABLE_AUTH = 'false';

    @Module({
      imports: [
        ConfigModule.forRoot({ ignoreEnvFile: true, validate: c => c }),
      ],
    })
    class HttpLibraryModule {}

    const moduleRef = await Test.createTestingModule(
      {
        imports: [
          HttpLibraryModule,
          ConfigModule.forRoot({
            ignoreEnvFile: true,
            validationSchema: z.object({ DISABLE_AUTH: z.stringbool() }),
          }),
        ],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const configServices = moduleRef
      .get(ConfigService, { each: true, strict: false })
      .map(configService => configService.get('DISABLE_AUTH'));
    expect(configServices).toContain(false);
  });

  it('should keep the "skipProcessEnv" option of a "forRoot" call that looks like another one', async () => {
    process.env.HIDDEN_VARIABLE = 'secret';

    const moduleRef = await Test.createTestingModule(
      {
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true }),
          ConfigModule.forRoot({ ignoreEnvFile: true, skipProcessEnv: true }),
        ],
      },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    const values = moduleRef
      .get(ConfigService, { each: true, strict: false })
      .map(configService => configService.get('HIDDEN_VARIABLE'));
    expect(values).toContain(undefined);
  });

  it('should keep "forFeature" factories apart when their token and source are alike', async () => {
    const makeFactory = (value: string) =>
      registerAs('feature', () => ({ value }));
    const first = makeFactory('first');
    const second = makeFactory('second');

    @Module({
      imports: [ConfigModule.forFeature(first)],
      providers: [
        { provide: 'FIRST', useFactory: v => v, inject: [first.KEY] },
      ],
    })
    class FirstModule {}
    @Module({
      imports: [ConfigModule.forFeature(second)],
      providers: [
        { provide: 'SECOND', useFactory: v => v, inject: [second.KEY] },
      ],
    })
    class SecondModule {}

    const moduleRef = await Test.createTestingModule(
      { imports: [FirstModule, SecondModule] },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    expect(moduleRef.get('FIRST', { strict: false })).toEqual({
      value: 'first',
    });
    expect(moduleRef.get('SECOND', { strict: false })).toEqual({
      value: 'second',
    });
  });

  it('should register the same "forFeature" factory once', async () => {
    const factory = registerAs('shared', () => ({ value: 'shared' }));
    const featureModule = ConfigModule.forFeature(factory);

    @Module({ imports: [featureModule] })
    class FirstModule {}
    @Module({ imports: [featureModule] })
    class SecondModule {}

    const moduleRef = await Test.createTestingModule(
      { imports: [FirstModule, SecondModule] },
      { moduleIdGeneratorAlgorithm: 'deep-hash' },
    ).compile();

    expect(moduleRef.get(factory.KEY, { strict: false })).toEqual({
      value: 'shared',
    });
  });
});
