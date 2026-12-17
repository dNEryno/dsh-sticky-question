/**
 * Host half of dsh-sticky-question.
 *
 * The client half does the DOM work; this half only owns a JSONL log sink so a
 * user (or a bug report) can see what the client actually decided — the pinned
 * row, the row count, and why pinning failed. Transport is the DSH connection
 * RPC channel, same shape as other bundle plugins:
 *
 *   rpc.call('/sticky-question', 'log',  { event, ...fields })
 *   rpc.call('/sticky-question', 'tail', { limit })
 *   rpc.call('/sticky-question', 'info', {})
 *
 * Every endpoint answers `{ ok: true, value }` or `{ ok: false, error }`, and
 * nothing here is allowed to throw into the host: a logging plugin must never
 * be able to break a chat session.
 */
import { appendFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-sticky-question'

export const PLUGIN_VERSION = '0.5.1'

/** `connection` is the only service we need; declare it so a missing one is reported, not thrown. */
export const inject = ['connection']

export const CHANNEL = '/sticky-question'

/** Rotate at 2 MiB: a diagnostic log must not grow without bound. */
const LOG_LIMIT_BYTES = 2 * 1024 * 1024
const TAIL_DEFAULT = 100
const TAIL_MAX = 1000

/**
 * Resolve the log file. Explicit config wins; otherwise `$DSH_HOME/logs` and
 * then `~/.dsh/logs`. The path is never baked into the repo.
 */
export function resolveLogPath(config = {}) {
  const explicit = typeof config?.logFile === 'string' ? config.logFile.trim() : ''
  if (explicit !== '') return explicit
  const envHome = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const base = envHome !== '' ? envHome : join(homedir(), '.dsh')
  return join(base, 'logs', 'dsh-sticky-question.jsonl')
}

/** Rename to `<file>.1` once the log passes the size limit (single generation). */
async function rotateIfNeeded(file) {
  try {
    const info = await stat(file)
    if (info.size <= LOG_LIMIT_BYTES) return
    // Windows `rename` refuses an existing target, so drop the old generation
    // first — otherwise rotation silently stops working and the log grows.
    await rm(`${file}.1`, { force: true }).catch(() => {})
    await rename(file, `${file}.1`).catch(() => {})
  } catch {
    // Missing file is the normal first-write case.
  }
}

/** Append one JSON line. Field order is stable so the file diffs cleanly. */
export async function appendLog(file, entry) {
  await mkdir(dirname(file), { recursive: true })
  await rotateIfNeeded(file)
  await appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8')
}

/** Read the last `limit` non-empty lines; a missing log reads as an empty tail. */
export async function tailLog(file, limit = TAIL_DEFAULT) {
  try {
    const text = await readFile(file, 'utf8')
    const lines = text.split('\n').filter((line) => line !== '')
    return lines.slice(-limit)
  } catch {
    return []
  }
}

function normalizeLimit(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return TAIL_DEFAULT
  return Math.min(Math.max(1, Math.trunc(value)), TAIL_MAX)
}

export function apply(ctx, config = {}) {
  const logFile = resolveLogPath(config)
  const log = (message, data) => {
    try {
      ctx.logger?.info?.(`[sticky-question] ${message}`, data)
    } catch {
      // Never let logging break plugin load.
    }
  }

  const handler = async (endpoint, payload) => {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    try {
      if (endpoint === 'log') {
        const entry = { ts: new Date().toISOString(), source: 'client', ...body }
        await appendLog(logFile, entry)
        return { ok: true, value: { written: true } }
      }
      if (endpoint === 'tail') {
        const lines = await tailLog(logFile, normalizeLimit(body.limit))
        return { ok: true, value: { logFile, lines } }
      }
      if (endpoint === 'info') {
        return { ok: true, value: { logFile, channel: CHANNEL, version: PLUGIN_VERSION } }
      }
      return { ok: false, error: { code: 'unknown-endpoint', message: String(endpoint) } }
    } catch (error) {
      const message = String(error?.message ?? error)
      log('endpoint-failed', { endpoint: String(endpoint), error: message })
      return { ok: false, error: { code: 'log-failed', message } }
    }
  }

  try {
    ctx.connection.register(ctx, CHANNEL, handler)
    log('channel-registered', { channel: CHANNEL, logFile })
  } catch (error) {
    log('channel-register-failed', { error: String(error?.message ?? error) })
  }

  // One host-side line per launch, so `tail` always shows the newest boot.
  void appendLog(logFile, {
    ts: new Date().toISOString(),
    source: 'host',
    event: 'host-loaded',
    channel: CHANNEL,
  }).catch(() => {})
}
