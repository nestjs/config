import * as fs from 'fs';
import { Test } from '@nestjs/testing';
import { fileURLToPath } from 'node:url';
import { ConfigModule, ConfigService } from '../../lib/index.js';

describe('Environment variables override with expanded variables', () => {
  const envFilePath = fileURLToPath(
    new URL('.env.override-expand-test', import.meta.url),
  );

  beforeAll(() => {
    fs.writeFileSync(
      envFilePath,
      ['EXISTING_VAR=file_value', 'DERIVED_VAR=${EXISTING_VAR}_derived'].join(
        '\n',
      ),
    );
  });

  afterAll(() => {
    if (fs.existsSync(envFilePath)) {
      fs.unlinkSync(envFilePath);
    }
  });

  beforeEach(() => {
    process.env.EXISTING_VAR = 'process_value';
    delete process.env.DERIVED_VAR;
  });

  afterEach(() => {
    delete process.env.EXISTING_VAR;
    delete process.env.DERIVED_VAR;
  });

  it('should keep the process.env value when "override" is false', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          envFilePath,
          expandVariables: true,
          override: false,
        }),
      ],
    }).compile();
    const configService = moduleRef.get(ConfigService);

    expect(process.env.EXISTING_VAR).toBe('process_value');
    expect(process.env.DERIVED_VAR).toBe('process_value_derived');
    expect(configService.get('EXISTING_VAR')).toBe('process_value');
    expect(configService.get('DERIVED_VAR')).toBe('process_value_derived');
  });

  it('should use the .env file value when "override" is true', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          envFilePath,
          expandVariables: true,
          override: true,
        }),
      ],
    }).compile();
    const configService = moduleRef.get(ConfigService);

    expect(process.env.EXISTING_VAR).toBe('file_value');
    expect(process.env.DERIVED_VAR).toBe('file_value_derived');
    expect(configService.get('EXISTING_VAR')).toBe('file_value');
    expect(configService.get('DERIVED_VAR')).toBe('file_value_derived');
  });

  it('should still expand variables that only exist in process.env when "override" is true', async () => {
    process.env.ONLY_IN_PROCESS_ENV = 'from_process';
    const extraEnvFilePath = fileURLToPath(
      new URL('.env.override-expand-process-test', import.meta.url),
    );
    fs.writeFileSync(
      extraEnvFilePath,
      'FROM_PROCESS=${ONLY_IN_PROCESS_ENV}_expanded',
    );

    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: extraEnvFilePath,
            expandVariables: true,
            override: true,
          }),
        ],
      }).compile();
      const configService = moduleRef.get(ConfigService);

      expect(configService.get('FROM_PROCESS')).toBe('from_process_expanded');
    } finally {
      fs.unlinkSync(extraEnvFilePath);
      delete process.env.ONLY_IN_PROCESS_ENV;
      delete process.env.FROM_PROCESS;
    }
  });

  it('should write the expanded values to a custom "processEnv" target when "override" is true', async () => {
    const processEnv: Record<string, string> = {
      EXISTING_VAR: 'custom_value',
    };

    await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          envFilePath,
          expandVariables: { processEnv },
          override: true,
        }),
      ],
    }).compile();

    expect(processEnv.EXISTING_VAR).toBe('file_value');
    expect(processEnv.DERIVED_VAR).toBe('file_value_derived');
  });

  it('should expand a self-reference to the previous value when "override" is true', async () => {
    process.env.PLUGIN_PATH = '/usr/plugins';
    const prependEnvFilePath = fileURLToPath(
      new URL('.env.override-expand-prepend-test', import.meta.url),
    );
    fs.writeFileSync(
      prependEnvFilePath,
      [
        'PLUGIN_PATH=/opt/app/plugins:$PLUGIN_PATH',
        'WORKER_PLUGIN_PATH=/opt/worker/plugins:${PLUGIN_PATH}',
      ].join('\n'),
    );

    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: prependEnvFilePath,
            expandVariables: true,
            override: true,
          }),
        ],
      }).compile();
      const configService = moduleRef.get(ConfigService);

      expect(configService.get('PLUGIN_PATH')).toBe(
        '/opt/app/plugins:/usr/plugins',
      );
      expect(configService.get('WORKER_PLUGIN_PATH')).toBe(
        '/opt/worker/plugins:/opt/app/plugins:/usr/plugins',
      );
    } finally {
      fs.unlinkSync(prependEnvFilePath);
      delete process.env.PLUGIN_PATH;
      delete process.env.WORKER_PLUGIN_PATH;
    }
  });

  it('should expand a self-reference when "override" is true', async () => {
    const selfReferenceEnvFilePath = fileURLToPath(
      new URL('.env.override-expand-self-reference-test', import.meta.url),
    );
    fs.writeFileSync(
      selfReferenceEnvFilePath,
      ['SELF_REF=$SELF_REF', 'DEPENDS_ON_SELF_REF=$SELF_REF/z'].join('\n'),
    );

    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath: selfReferenceEnvFilePath,
            expandVariables: true,
            override: true,
          }),
        ],
      }).compile();
      const configService = moduleRef.get(ConfigService);

      expect(configService.get('SELF_REF')).toBe('');
      expect(configService.get('DEPENDS_ON_SELF_REF')).toBe('/z');
    } finally {
      fs.unlinkSync(selfReferenceEnvFilePath);
      delete process.env.SELF_REF;
      delete process.env.DEPENDS_ON_SELF_REF;
    }
  });

  describe('when a variable is named like the previous value of a self-reference', () => {
    const aliasName = 'NESTJS_CONFIG_PREVIOUS_VALUE_OF_AUTH_MODE';
    const selfReferencePath = fileURLToPath(
      new URL('.env.override-expand-alias-self', import.meta.url),
    );
    const aliasPath = fileURLToPath(
      new URL('.env.override-expand-alias-name', import.meta.url),
    );

    beforeEach(() => {
      process.env.AUTH_MODE = 'strict';
      fs.writeFileSync(selfReferencePath, 'AUTH_MODE=${AUTH_MODE:-disabled}');
      fs.writeFileSync(aliasPath, `${aliasName}=from_file`);
    });

    afterEach(() => {
      fs.rmSync(selfReferencePath, { force: true });
      fs.rmSync(aliasPath, { force: true });
      delete process.env.AUTH_MODE;
      delete process.env[aliasName];
    });

    async function loadAuthMode(envFilePath: string[]) {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            envFilePath,
            expandVariables: true,
            override: true,
          }),
        ],
      }).compile();
      return moduleRef.get(ConfigService);
    }

    it('should keep the previous value when a later env file defines it', async () => {
      const configService = await loadAuthMode([selfReferencePath, aliasPath]);

      expect(configService.get('AUTH_MODE')).toBe('strict');
      expect(configService.get(aliasName)).toBe('from_file');
    });

    it('should keep the previous value when an earlier env file defines it', async () => {
      const configService = await loadAuthMode([aliasPath, selfReferencePath]);

      expect(configService.get('AUTH_MODE')).toBe('strict');
      expect(configService.get(aliasName)).toBe('from_file');
    });

    it('should not replace a predefined variable of that name', async () => {
      fs.writeFileSync(
        selfReferencePath,
        `AUTH_MODE=\${AUTH_MODE:-disabled}\nUSES_ALIAS=\${${aliasName}}`,
      );
      process.env[aliasName] = 'predefined';
      const configService = await loadAuthMode([selfReferencePath]);

      expect(configService.get('AUTH_MODE')).toBe('strict');
      expect(configService.get('USES_ALIAS')).toBe('predefined');
      expect(process.env[aliasName]).toBe('predefined');
    });
  });
});
