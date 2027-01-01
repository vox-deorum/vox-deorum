import { describe, it, expect, vi } from 'vitest'
import { formatAge, formatDuration, formatFileSize, getStatusSeverity, getStatusText } from '@/presentation/telemetry-utils'

describe('formatDuration', () => {
  it('formats across unit boundaries', () => {
    expect(formatDuration(0.0005)).toBe('500ns')
    expect(formatDuration(0.5)).toBe('500μs')
    expect(formatDuration(12.34)).toBe('12.3ms')
    expect(formatDuration(1500)).toBe('1.50s')
    expect(formatDuration(65000)).toBe('1m 5.0s')
  })

  it('carries rounded seconds into minutes', () => {
    expect(formatDuration(59900)).toBe('59.90s')
    expect(formatDuration(60000)).toBe('1m 0.0s')
    expect(formatDuration(119949)).toBe('1m 59.9s')
    expect(formatDuration(119951)).toBe('2m 0.0s')
    expect(formatDuration(119960)).toBe('2m 0.0s')
    expect(formatDuration(119999)).toBe('2m 0.0s')
    expect(formatDuration(120000)).toBe('2m 0.0s')
    expect(formatDuration(120100)).toBe('2m 0.1s')
    expect(formatDuration(3599960)).toBe('60m 0.0s')
    expect(formatDuration(7199960)).toBe('120m 0.0s')
  })

  it('keeps other durations unchanged', () => {
    expect(formatDuration(125678)).toBe('2m 5.7s')
    expect(formatDuration(-1)).toBe('-1000000ns')
  })
})

describe('formatFileSize', () => {
  it('formats bytes through gigabytes', () => {
    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(2048)).toBe('2.0 KB')
    expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB')
  })
})

describe('formatAge', () => {
  it('rounds to the nearest minute, hour or day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-10T12:00:00Z'))
    const ago = (seconds: number) => formatAge(new Date(Date.now() - seconds * 1000))
    expect(ago(29)).toBe('just now')
    expect(ago(40)).toBe('1 min ago')
    expect(ago(5 * 60)).toBe('5 min ago')
    expect(ago(2 * 3600)).toBe('2 h ago')
    expect(formatAge('2026-01-07T12:00:00Z')).toBe('3 d ago')
    vi.useRealTimers()
  })
})

describe('getStatusSeverity', () => {
  it('colors OK and ERROR and leaves UNSET neutral', () => {
    expect(getStatusSeverity(1)).toBe('success')
    expect(getStatusSeverity(2)).toBe('danger')
    expect(getStatusSeverity(0)).toBe('secondary')
  })
})

describe('getStatusText', () => {
  it('maps OpenTelemetry status codes', () => {
    expect(getStatusText(0)).toBe('UNSET')
    expect(getStatusText(1)).toBe('OK')
    expect(getStatusText(2)).toBe('ERROR')
    expect(getStatusText(99)).toBe('UNKNOWN')
  })
})
