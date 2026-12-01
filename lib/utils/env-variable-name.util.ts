/**
 * Returns whether "name" can be used as the name of an environment variable
 * in process.env. A name with a NUL character (or a "=" after its first
 * character) can't be: process.env doesn't use it as is, but reads or assigns
 * another variable (e.g. "A" for "A\0B").
 */
export function isEnvVariableName(name: string): boolean {
  // Windows has variables whose name starts with "=" (e.g. "=C:")
  return !name.includes('\0') && !name.includes('=', 1);
}
