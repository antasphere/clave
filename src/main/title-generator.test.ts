import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  inMemorySessionWindows,
  installSessionWindows,
  type SessionWindowsPort
} from './sessions/windows'

// The module reaches for Electron, the PTY backend's login-shell env and the
// history store at import; none of them is needed here. The CLI itself is a
// stub: what it was asked and what it answered is the whole of these tests.

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  prompts: [] as string[],
  stdout: 'follow the first message',
  /** Replies handed out one per call before `stdout` takes over. */
  replies: [] as string[],
  error: null as Error | null,
  /** The launch profile manager's Claude-CLI resolver, answering with the tab's profile. */
  resolve: vi.fn(),
  profile: {
    id: 'work',
    name: 'Work',
    family: 'claude' as const,
    command: ['/opt/agents/claude-work', '--profile', 'work'],
    additionalArgs: ['--add-dir', '/tmp']
  },
  /** The account store: one token account, `acct-work`. */
  getToken: vi.fn((id: string | undefined) =>
    id === 'acct-work' ? 'sk-ant-oat01-account' : undefined
  )
}))
// The generator imports no Electron (PRDCT-3293): asking for it fails the import.
vi.mock('electron', () => {
  throw new Error('the title generator imported electron')
})
vi.mock('child_process', () => ({ execFile: mocks.execFile }))
// The login shell of the machine this was found on: a Nushell profile that
// exported a `claude setup-token` token as ANTHROPIC_API_KEY.
vi.mock('./sessions/adapters/pty-backend', () => ({
  getLoginShellEnv: () => ({
    PATH: '/bin',
    CLAUDECODE: '1',
    ANTHROPIC_API_KEY: 'sk-ant-oat01-login'
  }),
  getUserShell: () => '/bin/zsh',
  accountTokenForSpawn: (kind: string, id: string | undefined) =>
    kind === 'claude' ? mocks.getToken(id) : undefined
}))
vi.mock('./launch-profile-manager', () => ({
  launchProfileManager: { resolveClaudeCli: mocks.resolve }
}))
// The profile's command is found on the login PATH: it starts directly.
vi.mock('./shell-launch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./shell-launch')>()),
  findExecutable: (command: string) => command
}))
vi.mock('./session-history', () => ({ TITLE_HELPER_MARKER: 'Generate a short 2-4 word title' }))
// A terminal's transcript, faked: the generator finds it under the home's
// .claude/projects, polls it with watchFile and reads the appended region
// through fs.promises. The home is a path that exists nowhere, so nothing of
// the machine's own transcripts is read or written by these tests.
const transcripts = vi.hoisted(() => ({
  home: '/clave-title-tests-home',
  files: new Map<string, string>(),
  watchers: new Map<string, (curr: { size: number }) => void>()
}))
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  return {
    ...real,
    existsSync: (p: string) => transcripts.files.has(p) || real.existsSync(p),
    watchFile: (p: string, _options: unknown, cb: (curr: { size: number }) => void) => {
      transcripts.watchers.set(p, cb)
    },
    unwatchFile: (p: string) => {
      transcripts.watchers.delete(p)
    },
    promises: {
      ...real.promises,
      open: async (p: string, flags: string): Promise<unknown> => {
        if (!transcripts.files.has(p)) return real.promises.open(p, flags)
        const bytes = (): Buffer => Buffer.from(transcripts.files.get(p) ?? '', 'utf-8')
        return {
          stat: async () => ({ size: bytes().length }),
          read: async (buf: Buffer, offset: number, length: number, position: number) => {
            bytes().copy(buf, offset, position, position + length)
            return { bytesRead: length, buffer: buf }
          },
          close: async () => {}
        }
      }
    }
  }
})
vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('os')>()),
  homedir: () => transcripts.home
}))

import {
  cleanup,
  disableTitleGeneration,
  enableTitleGenerationForTests,
  notifyChatMessage,
  resetShutdownForTests,
  scheduleChatTitle,
  scheduleTitleGeneration,
  titleGenerationDisabled,
  titleGenerationTestHooks,
  watchedTitleSessionsForTests
} from './title-generator'
import { helperCliArgs } from './helpers/runner'
import { titleHelper } from './helpers/title'

/** The arguments a title is asked with on the helper's defaults. */
const TITLE_CLI_ARGS = helperCliArgs(titleHelper.systemPrompt, titleHelper)

describe('title generation CLI arguments', () => {
  it('asks Haiku for one turn with no MCP server, skill or tool', () => {
    expect(TITLE_CLI_ARGS.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
    expect(TITLE_CLI_ARGS).toContain('--strict-mcp-config')
    const config = TITLE_CLI_ARGS[TITLE_CLI_ARGS.indexOf('--mcp-config') + 1]
    expect(JSON.parse(config)).toEqual({ mcpServers: {} })
    expect(TITLE_CLI_ARGS).toContain('--disable-slash-commands')
    expect(TITLE_CLI_ARGS[TITLE_CLI_ARGS.indexOf('--tools') + 1]).toBe('')
  })

  it('gives the helper a system prompt of its own', () => {
    const value = TITLE_CLI_ARGS[TITLE_CLI_ARGS.indexOf('--system-prompt') + 1]
    expect(value).toMatch(/not an assistant/)
  })

  it('keeps the user settings in force and the prompt off the command line', () => {
    // `--setting-sources ''` would drop an auth helper; a positional prompt
    // would be swallowed by the variadic `--tools`.
    expect(TITLE_CLI_ARGS).not.toContain('--setting-sources')
    expect(TITLE_CLI_ARGS.at(-1)).toBe('')
    expect(TITLE_CLI_ARGS.at(-2)).toBe('--tools')
  })
})

// A chat tab has no PTY and no transcript watcher, so nothing named it: it kept
// its folder name for the conversation's whole life. These pin the main-process
// half of the fix: a fresh chat tab is named by its first message worth a
// title, once, and a resumed or closed one is left alone.

type Callback = (err: Error | null, stdout: string, stderr: string) => void
let sequence = 0
/** A window the tab is in, as the session windows port names it: its key,
 *  and what the per-window arm sent it. */
function window(): { win: string; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn()
  const key = `win-${++sequence}`
  const port: SessionWindowsPort = {
    ...inMemorySessionWindows(),
    send: (windowKey, channel, ...args) => {
      if (windowKey === key) send(channel, ...args)
    }
  }
  installSessionWindows(port)
  return { win: key, send }
}
async function settled(): Promise<void> {
  // A title may take two tries (the retry), each a few ticks of its own.
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setImmediate(resolve))
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.prompts.length = 0
  mocks.stdout = 'follow the first message'
  mocks.replies.length = 0
  mocks.error = null
  mocks.resolve.mockReturnValue(mocks.profile)
  mocks.execFile.mockImplementation(
    (_cmd: string, _args: string[], _opts: unknown, callback: Callback) => {
      const stdin = { write: (text: string) => mocks.prompts.push(text), end: vi.fn() }
      const reply = mocks.replies.length ? mocks.replies.shift()! : mocks.stdout
      setImmediate(() => callback(mocks.error, reply, ''))
      return { stdin }
    }
  )
})
// The opt-out is one per process, like the module: no test leaves it on.
afterEach(() => enableTitleGenerationForTests())

describe('a chat tab is named by its first message', () => {
  it('continues the title queue after an account lookup refuses a job synchronously', async () => {
    const { win, send } = window()
    const refused = `chat-refused-${++sequence}`
    mocks.getToken.mockImplementationOnce(() => {
      throw new Error('The selected Claude account is no longer available.')
    })
    scheduleChatTitle(refused, { claudeProfileId: 'removed-account' })
    notifyChatMessage(refused, 'please name the tab from this first message', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()

    const next = `chat-default-${++sequence}`
    scheduleChatTitle(next)
    notifyChatMessage(next, 'please name this later Default tab from its first message', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${next}`, 'follow the first message')
    cleanup(refused)
    cleanup(next)
  })

  it('asks the CLI for a title from the first message and hands it to the tab', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(mocks.execFile.mock.calls[0][0]).toBe('/opt/agents/claude-work')
    expect(mocks.execFile.mock.calls[0][1]).toEqual(['--profile', 'work', ...TITLE_CLI_ARGS])
    expect(mocks.prompts.join('')).toContain('follow the first message I send')
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
  })

  it('runs the CLI in a one-shot environment: no nested marker, the token where the CLI reads it, time to boot', async () => {
    // With the token left in ANTHROPIC_API_KEY the API answers 401 and the
    // CLI retries past any timeout; the heuristic then named every tab.
    const id = `chat-${++sequence}`
    const { win } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    const opts = mocks.execFile.mock.calls[0][2] as { env: Record<string, string>; timeout: number }
    expect(opts.env.CLAUDECODE).toBeUndefined()
    expect(opts.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(opts.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-login')
    expect(opts.env.PATH).toBe('/bin')
    expect(opts.timeout).toBeGreaterThanOrEqual(30000)
  })

  it("runs the agent the tab runs: its workspace's profile, on its account", async () => {
    // A tab on a custom Claude profile and a token account is named by that
    // command on that account — the same as the conversation itself, so a
    // usage cap or a binary only the profile knows never lands on the machine
    // login by surprise.
    const id = `chat-${++sequence}`
    const { win } = window()
    scheduleChatTitle(id, {
      workspaceId: 'ws-1',
      launchProfileId: 'chat:claude:work',
      claudeProfileId: 'acct-work',
      configDir: '/Users/me/.claude-work'
    })
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.resolve).toHaveBeenCalledWith('ws-1', 'chat:claude:work')
    const opts = mocks.execFile.mock.calls[0][2] as { env: Record<string, string> }
    expect(opts.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-account')
    expect(opts.env.CLAUDE_CONFIG_DIR).toBe('/Users/me/.claude-work')
  })

  it('asks once: a later message changes nothing', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message', win)
    await settled()
    notifyChatMessage(id, 'now make the second message change nothing at all', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('a slash command or a bare yes does not spend the title; the next real message does', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, '/help', win)
    notifyChatMessage(id, 'yes', win)
    notifyChatMessage(id, '  ok  ', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    notifyChatMessage(id, 'refactor the session store into smaller slices', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
  })

  it('a tab that was never scheduled (a resumed conversation) keeps its name', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    notifyChatMessage(id, 'please make the sidebar tab follow the first message', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('a closed tab is forgotten before its first message', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    cleanup(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it("falls back to the message's own words when the CLI is missing", async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.error = new Error('spawn claude ENOENT')
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please fix the auth middleware timeout on login', win)
    await settled()
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'fix the auth middleware')
  })

  it('a label Haiku puts before the title does not reach the tab', async () => {
    // Found on a tab named "lowercase title, 2-4 words: explain centra": six
    // words passed the word count, and the line break collapsed in the sidebar.
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.stdout = 'lowercase title, 2-4 words:\n\nexplain centra\n'
    scheduleChatTitle(id)
    notifyChatMessage(id, 'tell me more about centra', win)
    await settled()
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'explain centra')
  })

  it('a reply on several lines that is not a label and a title falls back to the message', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.stdout = 'fix auth middleware\nfor login'
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please fix the auth middleware timeout on login', win)
    await settled()
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'fix the auth middleware')
  })

  it('a label on the title line itself is stripped, not the whole reply refused', async () => {
    // PRDCT-4326: "Title: fix auth middleware" used to fall to the heuristic.
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.stdout = 'Title: fix auth middleware'
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please repair the login timeout in the auth layer', win)
    await settled()
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'fix auth middleware')
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
  })

  it('a title with a colon in it is kept', async () => {
    // Server log: Rejected bad title ... "lane d merge flow: mergeable-ready pr #74".
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.stdout = 'merge flow: ready pr\n'
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please look at the lane d merge flow for the ready pr', win)
    await settled()
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'merge flow: ready pr')
  })

  it("the person's output style after the title does not reach the tab", async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.stdout = 'fix auth middleware\n\nNext: nothing.\n'
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please repair the login timeout in the auth layer', win)
    await settled()
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'fix auth middleware')
  })

  it('a reply that answers the message is asked ONCE more before the heuristic', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.replies.push(
      "I'll look into the timeout. First, a few questions:\n1. Which route?\n2. Since when?",
      'fix auth timeout'
    )
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please fix the auth middleware timeout on login', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'fix auth timeout')
  })

  it('two replies that are no title fall to the heuristic, and say why on stderr', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const id = `chat-${++sequence}`
    const { win, send } = window()
    mocks.stdout = 'Sure! Here is what I would do:\n- read the middleware\n- add a test'
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please fix the auth middleware timeout on login', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'fix the auth middleware')
    const said = warn.mock.calls.map((call) => call.join(' ')).join('\n')
    expect(said).toMatch(/no title from the model \(unreadable/)
    warn.mockRestore()
  })

  it('a long first message full of questions goes in as data, clipped, the ask after it', async () => {
    // The tab that was named "in clave. we often": a 4,425-character first
    // message, pasted raw after the instruction, was answered 4 times in 5.
    const id = `chat-${++sequence}`
    const { win, send } = window()
    const questions = Array.from(
      { length: 40 },
      (_, i) =>
        `Question ${i + 1}: in clave, we often see the helper answer instead of naming; why?`
    ).join('\n')
    const message = `in clave. we often get tabs named badly.\n${questions}\nTAIL-NEVER-SENT`
    expect(message.length).toBeGreaterThan(3000)
    scheduleChatTitle(id)
    notifyChatMessage(id, message, win)
    await settled()
    const prompt = mocks.prompts.join('')
    expect(prompt.startsWith('Generate a short 2-4 word title')).toBe(true)
    const open = prompt.indexOf('<message>\n')
    const close = prompt.indexOf('\n</message>')
    expect(open).toBeGreaterThan(0)
    expect(close).toBeGreaterThan(open)
    // The message sits between the tags, clipped, and the instruction comes after.
    expect(prompt.slice(open, close)).toContain('in clave. we often get tabs named badly.')
    expect(prompt).not.toContain('TAIL-NEVER-SENT')
    expect(close - open).toBeLessThan(1600)
    expect(prompt.slice(close)).toMatch(/Reply with the title alone/)
    // And the CLI is told it is a function, not an agent.
    const args = mocks.execFile.mock.calls[0][1] as string[]
    expect(args[args.indexOf('--system-prompt') + 1]).toMatch(/never answer/)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
  })

  it('a window gone before the title arrived receives nothing', async () => {
    const id = `chat-${++sequence}`
    const { send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message', 'gone-window')
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })
})

// A fixture daemon on the Echo adapter must reach no provider (the native
// mobile wave, 9 November 2026), and every fresh chat was named by the
// tab-title helper, a `claude -p` one-shot under the machine's login, the
// Echo chat included. The standalone entry's `--no-titles` sets the opt-out
// below; the app never does. Both call sites are guarded: the chat path
// (`scheduleChatTitle` then the first message) and the terminal path
// (`scheduleTitleGeneration`), and the title's own call into the helpers'
// runner refuses as well.
describe("the daemon's opt-out names no tab", () => {
  // The quit tests below shut the door; these run with it open.
  beforeEach(() => resetShutdownForTests())

  it('is off by default and says what turned it off', () => {
    expect(titleGenerationDisabled()).toBeNull()
    disableTitleGeneration('--no-titles')
    expect(titleGenerationDisabled()).toBe('--no-titles')
  })

  it('the test hooks answer the opt-out as the module holds it: null while titles run, the flag once they are off', () => {
    const hooks = titleGenerationTestHooks()
    expect(hooks.disabled()).toBeNull()
    hooks.disable('--no-titles')
    expect(hooks.disabled()).toBe('--no-titles')
    expect(titleGenerationDisabled()).toBe('--no-titles')
    hooks.enable()
    expect(hooks.disabled()).toBeNull()
    expect(titleGenerationDisabled()).toBeNull()
  })

  it("the test hooks' launch is the one-shot a title starts, resolved by the helpers' runner and never run", async () => {
    const hooks = titleGenerationTestHooks()
    const launch = await hooks.launch()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(launch.file).toBe('/opt/agents/claude-work')
    expect(launch.pathEnv).toBe('/bin')
    expect(hooks.locate('codex')).toBe('codex')
    // The same file and arguments a real title then starts with.
    const id = `chat-${++sequence}`
    const { win } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(mocks.execFile.mock.calls[0][0]).toBe(launch.file)
    expect(mocks.execFile.mock.calls[0][1]).toEqual(launch.args)
  })

  it("a fresh chat's first message starts no CLI and names nothing", async () => {
    disableTitleGeneration('--no-titles')
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('a chat scheduled before the opt-out is not named after it either', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    disableTitleGeneration('--no-titles')
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('a fresh terminal session is not watched for its first message', () => {
    const before = watchedTitleSessionsForTests()
    disableTitleGeneration('--no-titles')
    const id = `term-${++sequence}`
    scheduleTitleGeneration(id, '/tmp/never-watched', `claude-${id}`, null)
    expect(watchedTitleSessionsForTests()).toBe(before)
    cleanup(id)
  })

  /** A terminal's transcript as Claude Code writes it, under the faked home. */
  function transcript(
    cwd: string,
    claudeSessionId: string
  ): { userMessage(text: string): Promise<void>; forget(): void } {
    const file = `${transcripts.home}/.claude/projects/${cwd.replace(/[/.]/g, '-')}/${claudeSessionId}.jsonl`
    transcripts.files.set(file, '')
    return {
      /** The user's message lands in the transcript, and the poll sees the file grow. */
      async userMessage(text: string): Promise<void> {
        const line = JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
        transcripts.files.set(file, `${transcripts.files.get(file) ?? ''}${line}\n`)
        transcripts.watchers.get(file)?.({
          size: Buffer.byteLength(transcripts.files.get(file) ?? '')
        })
        for (let i = 0; i < 4; i++) await settled()
      },
      forget(): void {
        transcripts.files.delete(file)
        transcripts.watchers.delete(file)
      }
    }
  }

  // The guards are checked one by one (the verifier's round 1, F4): each of
  // the four has a behaviour of its own, so each is pinned by a test that
  // goes red when that guard alone is removed.

  it('control: a terminal watched with titles on is named by the first message of its transcript', async () => {
    const id = `term-${++sequence}`
    const { win, send } = window()
    const t = transcript('/tmp/watched-control', `claude-${id}`)
    try {
      scheduleTitleGeneration(id, '/tmp/watched-control', `claude-${id}`, win)
      await t.userMessage('please make the sidebar tab follow the first message I send')
      expect(mocks.execFile).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
    } finally {
      cleanup(id)
      t.forget()
    }
  })

  it('a terminal watched before the opt-out whose first message lands after it starts no CLI', async () => {
    const id = `term-${++sequence}`
    const { win, send } = window()
    const t = transcript('/tmp/watched-before', `claude-${id}`)
    try {
      const before = watchedTitleSessionsForTests()
      scheduleTitleGeneration(id, '/tmp/watched-before', `claude-${id}`, win)
      expect(watchedTitleSessionsForTests()).toBe(before + 1)
      disableTitleGeneration('--no-titles')
      await t.userMessage('please make the sidebar tab follow the first message I send')
      expect(mocks.execFile).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    } finally {
      cleanup(id)
      t.forget()
    }
  })

  it('a chat scheduled while titles are off is not named even once they are back on', async () => {
    disableTitleGeneration('--no-titles')
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    enableTitleGenerationForTests()
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('a message sent while titles are off does not spend the chat: the first message once they are back on names it', async () => {
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    disableTitleGeneration('--no-titles')
    notifyChatMessage(id, 'this message lands while the titles are off', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    enableTitleGenerationForTests()
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(mocks.prompts.join('')).toContain('please make the sidebar tab follow')
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
  })

  it('titles run again once the opt-out is lifted', async () => {
    disableTitleGeneration('--no-titles')
    enableTitleGenerationForTests()
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
  })
})

// The quit ends the one-shot CLI (PRDCT-3375): wave 3's verifier found a
// `claude -p` alive after the server had stopped, a child in its own process
// group that nothing of the sessions' shutdown reached. `cancelAll` is what
// the sessions' shutdown calls now.
describe('a quit ends the title jobs', () => {
  afterEach(async () => {
    const { resetShutdownForTests } = await import('./title-generator')
    resetShutdownForTests()
  })

  it("a title asked for AFTER the quit's shutdown starts no CLI", async () => {
    const { shutdown } = await import('./title-generator')
    shutdown()
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalledWith(`session:auto-title:${id}`, expect.anything())
  })

  it('cancelAll alone leaves the door open: a tab opened after the last window closed is still named', async () => {
    // Round 2 of the verifier: the sessions' shutdown also runs when the last
    // window closes on macOS, which is not a quit; a door shut there left
    // every later chat tab unnamed, silently, for the rest of the process.
    const { cancelAll } = await import('./title-generator')
    cancelAll()
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(`session:auto-title:${id}`, 'follow the first message')
  })

  it('signals the running CLI, and its late answer names no tab', async () => {
    const { cancelAll, runningTitleJobs } = await import('./title-generator')
    let finish!: Callback
    const kill = vi.fn()
    const exitListeners: Array<() => void> = []
    mocks.execFile.mockImplementation(
      (_cmd: string, _args: string[], _opts: unknown, callback: Callback) => {
        finish = callback
        return {
          stdin: { write: vi.fn(), end: vi.fn() },
          kill,
          once: (event: string, listener: () => void) => {
            if (event === 'exit') exitListeners.push(listener)
          }
        }
      }
    )
    const id = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(id)
    notifyChatMessage(id, 'please make the sidebar tab follow the first message I send', win)
    await settled()
    expect(runningTitleJobs()).toBe(1)
    cancelAll()
    expect(kill).toHaveBeenCalledWith('SIGTERM')
    // The CLI dies on the signal: its callback reports the kill.
    for (const listener of exitListeners) listener()
    finish(new Error('killed'), '', '')
    await settled()
    expect(runningTitleJobs()).toBe(0)
    // Before the change the kill's error fell to the heuristic, which named
    // the tab on its way out.
    expect(send).not.toHaveBeenCalledWith(`session:auto-title:${id}`, expect.anything())
  })

  it('refuses the jobs still queued behind the running one', async () => {
    const { cancelAll } = await import('./title-generator')
    const kill = vi.fn()
    mocks.execFile.mockImplementation(() => ({
      stdin: { write: vi.fn(), end: vi.fn() },
      kill,
      once: vi.fn()
    }))
    const first = `chat-${++sequence}`
    const second = `chat-${++sequence}`
    const { win, send } = window()
    scheduleChatTitle(first)
    scheduleChatTitle(second)
    notifyChatMessage(first, 'please make the sidebar tab follow the first message I send', win)
    notifyChatMessage(second, 'and name the second tab from its own first message too', win)
    await settled()
    // One CLI at a time: the second waits in the queue.
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    cancelAll()
    await settled()
    expect(kill).toHaveBeenCalledTimes(1)
    expect(mocks.execFile).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalledWith(`session:auto-title:${second}`, expect.anything())
  })
})
