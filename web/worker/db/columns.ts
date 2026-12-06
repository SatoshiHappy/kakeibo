// 結果の行の schema に使う列の型(SQLite は INTEGER を number、TEXT を string、真偽の式を 0・1 で返す)
import { z } from 'zod'
import { ORIGIN_CODES } from '../../shared/origins'

export const int = z.number().int()
export const intOrNull = int.nullable()
export const text = z.string()
export const textOrNull = text.nullable()
/** 入出金の出所(参照の表 entry_origins) */
export const origin = z.enum(ORIGIN_CODES)
export const originOrNull = origin.nullable()
/** 真偽の式(`x IS NOT NULL`・`EXISTS (...)`)の 0・1 */
export const flag = z.union([z.literal(0), z.literal(1)])
