/** The `default` arm of an exhaustive switch: a type error when a case is missing. */
export function assertNever(value: never, what: string): never {
  throw new Error(`Unhandled ${what}: ${String(value)}`);
}
