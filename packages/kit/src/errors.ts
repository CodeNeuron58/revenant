// Error classes the kit throws. Each one is raised synchronously, before any
// transaction starts, so a rejected call leaves the document unchanged. The
// one exception is InvalidUpdateError for bytes that decode but fail while Yjs
// applies them: Yjs has no rollback, so part of that update may remain.

/** Thrown by `defineDoc` when a schema is invalid or declares no Fields (Req 1.3, 1.7, 1.9). */
export class SchemaError extends Error {
  override readonly name = 'SchemaError';
  /** Name of the schema that failed, when it could be read. */
  readonly schemaName: string | undefined;
  /** Every offending field path, such as `title` or `items.qty`. Empty when the problem is not a single field. */
  readonly paths: readonly string[];

  constructor(
    message: string,
    details: { readonly schemaName?: string; readonly paths?: readonly string[] } = {},
  ) {
    super(message);
    this.schemaName = details.schemaName;
    this.paths = Object.freeze([...(details.paths ?? [])]);
  }
}

/** Thrown when App code writes to a key that is not a Field in the schema (Req 2.1). */
export class UnknownFieldError extends Error {
  override readonly name = 'UnknownFieldError';
  readonly key: string;

  constructor(key: string) {
    super(`Unknown field '${key}': it is not declared in the schema`);
    this.key = key;
  }
}

/** Thrown when App code calls an operation that the Field's merge policy does not define (Req 2.3). */
export class PolicyOperationError extends Error {
  override readonly name = 'PolicyOperationError';
  readonly field: string;
  readonly policy: string;
  readonly op: string;

  constructor(field: string, policy: string, op: string) {
    super(`Field '${field}' uses the '${policy}' policy, which has no '${op}' operation`);
    this.field = field;
    this.policy = policy;
    this.op = op;
  }
}

/** Thrown when a counter increment is not a safe integer or would leave ±(2^53 − 1) (Req 3.13). */
export class CounterRangeError extends Error {
  override readonly name = 'CounterRangeError';
  readonly field: string;

  constructor(field: string) {
    super(
      `Counter field '${field}' rejected the increment: it must be a safe integer ` +
        `and keep the value between -(2^53 - 1) and 2^53 - 1`,
    );
    this.field = field;
  }
}

/**
 * Thrown by the Update_Channel for empty or undecodable update bytes, before
 * anything changes (Req 8.9). It is also thrown for bytes that decode but fail
 * while Yjs applies them; Yjs has no rollback, so the document may then hold
 * part of that update.
 */
export class InvalidUpdateError extends Error {
  override readonly name = 'InvalidUpdateError';

  constructor(reason: string, options?: { readonly cause?: unknown }) {
    super(`Invalid update: ${reason}`, options);
  }
}

/** Thrown by the Update_Channel for bytes that do not decode as a State_Summary (Req 8.7). */
export class InvalidStateSummaryError extends Error {
  override readonly name = 'InvalidStateSummaryError';

  constructor(reason: string, options?: { readonly cause?: unknown }) {
    super(`Invalid State_Summary: ${reason}`, options);
  }
}
