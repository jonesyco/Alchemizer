/**
 * Every failure that reaches the user is a ConversionError with a stable code.
 * The UI maps codes to friendly messages; logs keep the technical detail.
 */
export type ErrorCode =
  | 'INPUT_NOT_FOUND'
  | 'INPUT_TOO_LARGE'
  | 'INPUT_EMPTY'
  | 'UNSUPPORTED_FORMAT'
  | 'NO_CONVERTER_ROUTE'
  | 'CORRUPT_INPUT'
  | 'MISSING_CODEC'
  | 'MISSING_TOOL'
  | 'PERMISSION_DENIED'
  | 'INSUFFICIENT_DISK_SPACE'
  | 'PATH_TRAVERSAL'
  | 'OUTPUT_EXISTS'
  | 'CANCELLED'
  | 'INTERRUPTED'
  | 'TIMEOUT'
  | 'TOOL_FAILED'
  | 'VERIFICATION_FAILED'
  | 'INVALID_OPTIONS'
  | 'INTERNAL';

export class ConversionError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly detail?: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ConversionError';
  }

  /** Errors the user can fix and retry (as opposed to "this file will never work"). */
  get retryable(): boolean {
    return ['PERMISSION_DENIED', 'INSUFFICIENT_DISK_SPACE', 'TIMEOUT', 'INTERRUPTED', 'TOOL_FAILED', 'MISSING_TOOL', 'MISSING_CODEC', 'CANCELLED', 'OUTPUT_EXISTS'].includes(this.code);
  }
}

/** Normalise anything thrown (Node errno errors, tool failures, strings) into a ConversionError. */
export function toConversionError(err: unknown): ConversionError {
  if (err instanceof ConversionError) return err;
  const e = err as { code?: string; message?: string; name?: string } | undefined;
  const message = e?.message ?? String(err);
  switch (e?.code) {
    case 'ENOENT':
      return new ConversionError('INPUT_NOT_FOUND', 'A file or folder could not be found.', message, { cause: err });
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return new ConversionError('PERMISSION_DENIED', 'Permission denied while reading or writing a file.', message, { cause: err });
    case 'ENOSPC':
      return new ConversionError('INSUFFICIENT_DISK_SPACE', 'The disk ran out of space.', message, { cause: err });
    case 'ABORT_ERR':
      return new ConversionError('CANCELLED', 'The job was cancelled.', message, { cause: err });
  }
  if (e?.name === 'AbortError') return new ConversionError('CANCELLED', 'The job was cancelled.', message, { cause: err });
  return new ConversionError('INTERNAL', 'An unexpected error occurred.', message, { cause: err });
}
