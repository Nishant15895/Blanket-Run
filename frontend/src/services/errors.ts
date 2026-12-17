export type ErrorCode =
  | 'ALREADY_CLAIMED' // the bundle is no longer AVAILABLE, or its version moved on
  | 'NEED_FILLED' // the shelter's need can't absorb this bundle
  | 'CONFLICT' // someone else changed the record since you loaded it
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'VALIDATION'
  | 'AUTH'

export class AppError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'AppError'
    this.code = code
  }
}

export function isAppError(error: unknown, code?: ErrorCode): error is AppError {
  return error instanceof AppError && (code === undefined || error.code === code)
}

/** Turn any thrown value into a short, friendly sentence for a toast or error panel. */
export function friendlyMessage(error: unknown): string {
  if (isAppError(error, 'ALREADY_CLAIMED')) return 'Already claimed. Another volunteer got there first.'
  if (isAppError(error, 'NEED_FILLED')) return 'Need already filled. That shelter has enough of this item on the way.'
  if (isAppError(error, 'CONFLICT')) return 'Someone else just changed this. We loaded the latest version, so please try again.'
  if (error instanceof Error && error.message) return error.message
  return 'Something went wrong. Please try again.'
}
