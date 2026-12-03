/**
 * A typed success/failure value used across every boundary (resolver → UI, Lambda → caller).
 * Errors are data, not exceptions, so callers must handle each `kind` explicitly.
 */
export type Result<T, E extends { kind: string }> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

export const err = <E extends { kind: string }>(error: E): { ok: false; error: E } => ({
  ok: false,
  error,
});

/** Transform the success value; failures pass through untouched. */
export function mapResult<T, U, E extends { kind: string }>(
  result: Result<T, E>,
  fn: (value: T) => U,
): Result<U, E> {
  return result.ok ? ok(fn(result.value)) : result;
}

/** Compile-time exhaustiveness guard for discriminated unions. */
export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}
