/**
 * Injection tokens
 */
export const CONFIGURATION_SERVICE_TOKEN = Symbol('CONFIG_SERVICE');
export const CONFIGURATION_TOKEN = 'CONFIGURATION_TOKEN';
export const CONFIGURATION_LOADER = 'CONFIGURATION_LOADER';
export const VALIDATED_ENV_LOADER = 'VALIDATED_ENV_LOADER';
export const CONFIGURATION_LOADED = Symbol('CONFIGURATION_LOADED');
export const LOAD_FACTORY_ENV = Symbol('LOAD_FACTORY_ENV');
// Value unique to a "forRoot" call (or a "forFeature" factory), so that Nest's
// "deep-hash" module ids, which can't see into the providers' factories,
// don't merge different calls into one module
export const CONFIGURATION_MODULE_ID = 'CONFIGURATION_MODULE_ID';

export const PARTIAL_CONFIGURATION_KEY = 'PARTIAL_CONFIGURATION_KEY';
export const PARTIAL_CONFIGURATION_PROPNAME = 'KEY';
// A symbol, so that no property path passed to "ConfigService#get" reaches it
export const VALIDATED_ENV_PROPNAME = Symbol('PROCESS_ENV_VALIDATED');
export const AS_PROVIDER_METHOD_KEY = 'asProvider';
