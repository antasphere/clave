import { createContext } from 'react'
import { parseResourceKey, resourceKey } from '@clave/contract/fleet'
import { isRemoteKey } from '../../../src/renderer/src/lib/fleet-identity'

/** Session working directory context so chat markdown images and `file://`
 *  links resolve relative paths (and remote fleet keys) without threading
 *  `cwd` through every intermediate row wrapper. */
export const ChatMarkdownContext = createContext<string | undefined>(undefined)

export const DIRECT_IMAGE_URL_RE =
  /^(?:https?:|blob:|data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+$)/i
const WINDOWS_DRIVE_PATH_RE = /^\/[A-Za-z]:\//

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function stripQueryHash(value: string): string {
  const q = value.indexOf('?')
  const h = value.indexOf('#')
  const cut = q === -1 ? h : h === -1 ? q : Math.min(q, h)
  return cut === -1 ? value : value.slice(0, cut)
}

function normalizePosixPath(base: string, rel: string): string {
  const raw = `${base.replace(/\/+$/, '')}/${rel}`
  const leading = raw.startsWith('/')
  const parts: string[] = []
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!leading) parts.push('..')
    } else {
      parts.push(segment)
    }
  }
  return `${leading ? '/' : ''}${parts.join('/')}`
}

export interface ResolvedLocalPath {
  /** Key passed to `window.electronAPI.readImageAsDataUrl`: either a local
   *  absolute path or a `clave-owner:file:<server>:<path>` key for remote tabs. */
  resourcePath: string
  /** Plain filesystem path for display. */
  displayPath: string
  /** Local OS path that `window.electronAPI.openPath` can open, or null on a
   *  remote fleet session where the path lives on another machine. */
  openableLocalPath: string | null
}

/** Resolve a markdown image `src` or `file://` link to a filesystem/fleet path,
 *  or null when it is an external HTTP(S)/data URL or cannot be resolved. */
export function resolveLocalPath(raw: string, cwd?: string): ResolvedLocalPath | null {
  const trimmed = raw.trim()
  if (!trimmed || DIRECT_IMAGE_URL_RE.test(trimmed)) return null

  const remote = !!(cwd && isRemoteKey(cwd))
  const remoteRoot = remote && cwd ? parseResourceKey('file', cwd) : null

  if (/^file:/i.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      if (url.hostname && url.hostname.toLowerCase() !== 'localhost') return null
      let pathname = safeDecode(url.pathname)
      if (WINDOWS_DRIVE_PATH_RE.test(pathname)) pathname = pathname.slice(1)
      if (!pathname) return null
      return {
        resourcePath: remoteRoot ? resourceKey('file', remoteRoot.serverId, pathname) : pathname,
        displayPath: pathname,
        openableLocalPath: remote ? null : pathname
      }
    } catch {
      return null
    }
  }

  // Reject any other explicit URL scheme (e.g. mailto:, clave:, etc.).
  const colon = trimmed.indexOf(':')
  const slash = trimmed.indexOf('/')
  if (colon !== -1 && (slash === -1 || colon < slash)) return null

  const cleanPath = safeDecode(stripQueryHash(trimmed))
  if (!cleanPath || cleanPath.startsWith('#')) return null

  if (cleanPath.startsWith('/')) {
    return {
      resourcePath: remoteRoot ? resourceKey('file', remoteRoot.serverId, cleanPath) : cleanPath,
      displayPath: cleanPath,
      openableLocalPath: remote ? null : cleanPath
    }
  }

  if (!cwd) return null
  const baseDir = remoteRoot ? remoteRoot.id : cwd
  if (!baseDir) return null
  const joined = normalizePosixPath(baseDir, cleanPath)
  return {
    resourcePath: remoteRoot ? resourceKey('file', remoteRoot.serverId, joined) : joined,
    displayPath: joined,
    openableLocalPath: remote ? null : joined
  }
}

const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:;"
const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`
const FULL_DOC_RE = /^\s*(?:<!doctype\s+html|<html[\s>])/i
const HEAD_OPEN_RE = /<head[^>]*>/i

/** Wrap an HTML snippet or full HTML document for display inside an inert
 *  sandboxed preview iframe (`sandbox=""`), injecting a strict CSP so scripts,
 *  external fetches, and nested frames cannot run even if sandbox were absent. */
export function buildHtmlPreviewDoc(source: string): string {
  if (FULL_DOC_RE.test(source)) {
    if (HEAD_OPEN_RE.test(source)) {
      return source.replace(HEAD_OPEN_RE, (match) => `${match}${CSP_META}`)
    }
    return `${CSP_META}${source}`
  }
  return (
    `<!doctype html><html><head><meta charset="utf-8">${CSP_META}` +
    `<style>html,body{margin:0;padding:12px;font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a;background:#ffffff;box-sizing:border-box}img{max-width:100%;height:auto}</style>` +
    `</head><body>${source}</body></html>`
  )
}
