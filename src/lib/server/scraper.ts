import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'

/**
 * File contract shared with src/scripts/loadDataFromSitemap.js:
 *   <SCRAPER_LOG_DIR>/scraper.lock         {pid, startedAt, source} while a run is alive
 *   <SCRAPER_LOG_DIR>/scraper-status.json  progress / result of the last run
 *   <SCRAPER_LOG_DIR>/load-data-*.log      stdout of each run (scripts/wrapper-load-data.sh)
 */
export const getLogDir = () =>
  process.env.SCRAPER_LOG_DIR || path.join(process.cwd(), 'logs')

const lockPath = () => path.join(getLogDir(), 'scraper.lock')
const statusPath = () => path.join(getLogDir(), 'scraper-status.json')

export const getWrapperPath = () =>
  process.env.SCRAPER_WRAPPER ||
  path.join(process.cwd(), 'scripts', 'wrapper-load-data.sh')

const LOCK_MAX_AGE_MS = 12 * 60 * 60 * 1000
const LAUNCH_GRACE_MS = 60 * 1000

export interface ScraperLock {
  pid: number
  startedAt: string
  source?: string
}

export interface ScraperRunStatus {
  state: 'running' | 'success' | 'failed'
  pid?: number
  source?: string
  startedAt: string
  updatedAt?: string
  finishedAt?: string | null
  totalUrls?: number
  processed?: number
  newProducts?: number
  updatedProducts?: number
  updatedPrices?: number
  deletedProducts?: number
  invalidUrls?: number
  errorCount?: number
  lastErrors?: string[]
  error?: string | null
}

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

let launchedAt = 0

/** Returns the live lock, or null if no run is alive (stale locks ignored). */
export const getActiveLock = (): ScraperLock | null => {
  const lock = readJson<ScraperLock>(lockPath())
  if (!lock) return null

  const age = Date.now() - new Date(lock.startedAt).getTime()
  if (!isPidAlive(lock.pid) || !(age < LOCK_MAX_AGE_MS)) return null

  return lock
}

export const isRunning = (): boolean =>
  getActiveLock() !== null || Date.now() - launchedAt < LAUNCH_GRACE_MS

export const getLastRunStatus = (): ScraperRunStatus | null => {
  const status = readJson<ScraperRunStatus>(statusPath())
  if (!status) return null

  // A run that died without writing its final state.
  if (status.state === 'running' && !getActiveLock()) {
    return { ...status, state: 'failed', error: status.error ?? 'interrupted' }
  }

  return status
}

const tailFile = (file: string, lines: number): string[] => {
  const fd = fs.openSync(file, 'r')
  try {
    const { size } = fs.fstatSync(fd)
    const length = Math.min(size, 256 * 1024)
    const buffer = Buffer.alloc(length)
    fs.readSync(fd, buffer, 0, length, size - length)
    const all = buffer.toString('utf8').split(/\r?\n/)
    if (length < size) all.shift() // first line is probably cut
    while (all.length && all[all.length - 1] === '') all.pop()
    return all.slice(-lines)
  } finally {
    fs.closeSync(fd)
  }
}

export const getLatestLog = (
  lines: number
): { file: string; modifiedAt: string; lines: string[] } | null => {
  const dir = getLogDir()
  let files: string[]
  try {
    files = fs
      .readdirSync(dir)
      .filter((name) => /^load-data-.*\.log$/.test(name))
      .sort()
  } catch {
    return null
  }

  const latest = files[files.length - 1]
  if (!latest) return null

  const full = path.join(dir, latest)
  return {
    file: latest,
    modifiedAt: fs.statSync(full).mtime.toISOString(),
    lines: tailFile(full, lines)
  }
}

/**
 * Starts scripts/wrapper-load-data.sh fully detached (double fork, so a PM2
 * restart of the web app does not kill the run). The scraper takes the lock
 * itself, so a concurrent cron run cannot start a second copy.
 */
export const launchScraper = (): void => {
  const wrapper = getWrapperPath()
  if (!fs.existsSync(wrapper)) {
    throw new Error('Scraper wrapper not found')
  }

  const child = spawn(
    'bash',
    ['-c', 'nohup bash "$0" >/dev/null 2>&1 &', wrapper],
    {
      cwd: process.cwd(),
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, SCRAPER_SOURCE: 'api' }
    }
  )
  child.unref()
  launchedAt = Date.now()
}
