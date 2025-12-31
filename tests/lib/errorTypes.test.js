// @ts-check

import { describe, expect, it } from 'vitest'
import {
  AppError,
  RouteError,
  DataError,
  ValidationError,
  NetworkError,
  isAppError,
  getUserMessage,
} from '../../src/lib/errorTypes.js'

describe('lib/errorTypes', () => {
  it('AppError carries kind + httpStatus + userMessage', () => {
    const err = new AppError('something broke', {
      kind: 'unknown',
      httpStatus: 500,
      userMessage: '操作失敗 · 請稍後再試',
    })
    expect(err.message).toBe('something broke')
    expect(err.kind).toBe('unknown')
    expect(err.httpStatus).toBe(500)
    expect(err.userMessage).toBe('操作失敗 · 請稍後再試')
    expect(err.name).toBe('AppError')
  })

  it('AppError defaults userMessage when omitted', () => {
    const err = new AppError('raw')
    expect(err.userMessage).toBe('操作失敗 · 請稍後再試')
    expect(err.kind).toBe('unknown')
  })

  it('AppError captures cause chain', () => {
    const root = new Error('root cause')
    const err = new AppError('wrapped', { cause: root })
    expect(err.cause).toBe(root)
  })

  it.each([
    { Class: RouteError, expectedKind: 'route', expectedName: 'RouteError' },
    { Class: DataError, expectedKind: 'data', expectedName: 'DataError' },
    { Class: ValidationError, expectedKind: 'validation', expectedName: 'ValidationError' },
    { Class: NetworkError, expectedKind: 'network', expectedName: 'NetworkError' },
  ])(
    '$expectedName subclass sets kind=$expectedKind and name',
    ({ Class, expectedKind, expectedName }) => {
      const err = new Class('boom')
      expect(err).toBeInstanceOf(AppError)
      expect(err).toBeInstanceOf(Class)
      expect(err.kind).toBe(expectedKind)
      expect(err.name).toBe(expectedName)
    }
  )

  it('isAppError discriminates AppError from native Error', () => {
    expect(isAppError(new AppError('x'))).toBe(true)
    expect(isAppError(new RouteError('x'))).toBe(true)
    expect(isAppError(new Error('x'))).toBe(false)
    expect(isAppError({ message: 'plain object' })).toBe(false)
    expect(isAppError(null)).toBe(false)
    expect(isAppError(undefined)).toBe(false)
  })

  it('getUserMessage returns AppError.userMessage', () => {
    const err = new ValidationError('field-x missing', { userMessage: '請填寫欄位 X' })
    expect(getUserMessage(err)).toBe('請填寫欄位 X')
  })

  it('getUserMessage falls back to message for plain Error', () => {
    expect(getUserMessage(new Error('plain'))).toBe('plain')
  })

  it('getUserMessage falls back to default for unknown shapes', () => {
    expect(getUserMessage(null)).toBe('出錯了 · 請稍後再試')
    expect(getUserMessage({})).toBe('出錯了 · 請稍後再試')
  })
})
