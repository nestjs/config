import { DynamicModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';

class FeatureModule {}
class AppModule {}

describe('ConditionalModule when the validation fails', () => {
  const error = new Error('DATABASE_URL is required');

  // Anew for each test: "ConfigModule" remembers that variables were loaded
  beforeEach(() => {
    vi.resetModules();
  });

  it.each([
    [
      'synchronously',
      () => {
        throw error;
      },
    ],
    ['asynchronously', () => Promise.reject(error)],
  ])(
    'should report the error of a validator that fails %s',
    async (_, validate) => {
      const { ConditionalModule, ConfigModule } =
        await import('../../lib/index.js');
      const appModule: DynamicModule = {
        module: AppModule,
        imports: [
          ConfigModule.forRoot({ ignoreEnvFile: true, validate }),
          ConditionalModule.registerWhen(FeatureModule, () => true),
        ],
      };

      await expect(
        Test.createTestingModule({ imports: [appModule] }).compile(),
      ).rejects.toThrow(error);
    },
  );
});
