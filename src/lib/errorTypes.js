// @ts-check

/**
 * @typedef {{ kind?: string, httpStatus?: number, userMessage?: string, cause?: Error }} ErrorOptions
 */

/**
 * Base class for typed application errors.
 * Distinguishes from generic Error by carrying kind + httpStatus + userMessage.
 */
export class AppError extends Error {
  /**
   * @param {string} message
   * @param {ErrorOptions} [options]
   */
  constructor(message, options = {}) {
    super(message)
    this.name = 'AppError'
    this.kind = options.kind || 'unknown'
    this.httpStatus = options.httpStatus
    this.userMessage = options.userMessage || '操作失敗 · 請稍後再試'
    if (options.cause) this.cause = options.cause
  }
}

/**
 * @param {string} message
 * @param {Omit<ErrorOptions, 'kind'>} [options]
 */
export class RouteError extends AppError {
  constructor(message, options = {}) {
    super(message, { ...options, kind: 'route' })
    this.name = 'RouteError'
  }
}

/**
 * @param {string} message
 * @param {Omit<ErrorOptions, 'kind'>} [options]
 */
export class DataError extends AppError {
  constructor(message, options = {}) {
    super(message, { ...options, kind: 'data' })
    this.name = 'DataError'
  }
}

/**
 * @param {string} message
 * @param {Omit<ErrorOptions, 'kind'>} [options]
 */
export class ValidationError extends AppError {
  constructor(message, options = {}) {
    super(message, { ...options, kind: 'validation' })
    this.name = 'ValidationError'
  }
}

/**
 * @param {string} message
 * @param {Omit<ErrorOptions, 'kind'>} [options]
 */
export class NetworkError extends AppError {
  constructor(message, options = {}) {
    super(message, { ...options, kind: 'network' })
    this.name = 'NetworkError'
  }
}

/**
 * @param {unknown} err
 * @returns {err is AppError}
 */
export function isAppError(err) {
  return err instanceof AppError
}

/**
 * @param {unknown} err
 * @returns {string}
 */
export function getUserMessage(err) {
  const target = /** @type {{ userMessage?: string, message?: string } | null | undefined} */ (err)
  return target?.userMessage || target?.message || '出錯了 · 請稍後再試'
}
