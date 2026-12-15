import { describe, it, expect } from 'vitest'
import { extractLogParams, filterLogs } from '@/presentation/log-utils'
import type { LogEntry } from '@/utils/types'

describe('extractLogParams', () => {
  it('keeps fixed fields, collects metadata params and leaves out transport and empty params', () => {
    const structured = extractLogParams({
      timestamp: 't1', level: 'info', message: 'Turn started', source: 'agents', transport: 'console',
      playerId: 3, turn: 42,
    })
    const plain = extractLogParams({ timestamp: 't2', level: 'debug', message: 'Ping', source: 'bridge', transport: 'file' })

    expect(structured.message).toBe('Turn started')
    expect(structured.params).toEqual({ playerId: 3, turn: 42 })
    expect(structured.params).not.toHaveProperty('transport')
    expect(plain.params).toBeUndefined()
  })
})

describe('filterLogs', () => {
  const logs: LogEntry[] = [
    { timestamp: 't1', level: 'debug', message: 'debug-agents', context: 'agents', source: 'agents' },
    { timestamp: 't2', level: 'info', message: 'info-agents', context: 'agents', source: 'agents' },
    { timestamp: 't3', level: 'warn', message: 'warn-bridge', context: 'bridge', source: 'bridge' },
    { timestamp: 't4', level: 'error', message: 'error-mcp', context: 'mcp', source: 'mcp' },
  ]
  const messages = (entries: LogEntry[]) => entries.map(entry => entry.message)

  it('combines level and source filters and keeps the default order', () => {
    expect(messages(filterLogs(logs, 'warn', ['bridge']))).toEqual(['warn-bridge'])
    expect(messages(filterLogs(logs, 'info', []))).toEqual(['info-agents', 'warn-bridge', 'error-mcp'])
    expect(messages(filterLogs(logs, 'debug', ['agents']))).toEqual(['debug-agents', 'info-agents'])
    expect(messages(filterLogs(logs, 'debug', []))).toEqual(['debug-agents', 'info-agents', 'warn-bridge', 'error-mcp'])
  })
})
