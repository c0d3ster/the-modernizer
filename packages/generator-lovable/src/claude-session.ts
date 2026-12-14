import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Lovable only lets approved partners call its MCP server from their own clients, so the CLI can't
 * call it directly. It runs a `claude -p` session instead, which uses the Lovable MCP server (and the
 * sign-in) already set up in the user's Claude Code, allowed only that server's tools and Read.
 */

export interface LovableProject {
  projectId: string
  editorUrl: string | null
  previewUrl: string | null
}

const RESULT_PREFIX = 'LOVABLE_RESULT:'
const IS_WINDOWS = process.platform === 'win32'

const run = (cmd: string, args: string[], input?: string): Promise<string> =>
  new Promise((resolve, reject) => {
    // claude is a .cmd shim on Windows, which only starts through a shell
    const child = spawn(cmd, args, { shell: IS_WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => { out += d.toString() })
    child.stderr.on('data', (d: Buffer) => { err += d.toString() })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.trim().slice(0, 500)}`))))
    child.stdin.end(input ?? '')
  })

/**
 * The Lovable server's tool prefix name (mcp__<name>__*), from `claude mcp list` or LOVABLE_MCP_SERVER.
 * A server added in Claude Code lists as "lovable"; a claude.ai connector lists as "claude.ai Lovable",
 * whose tools are mcp__claude_ai_Lovable__*.
 */
export const findLovableServer = async (): Promise<string> => {
  const fromEnv = process.env['LOVABLE_MCP_SERVER']
  if (fromEnv) return toolPrefixName(fromEnv)
  const name = parseLovableServer(await run('claude', ['mcp', 'list']))
  if (!name) throw new Error('no Lovable MCP server in `claude mcp list`; connect Lovable in Claude Code, or set LOVABLE_MCP_SERVER')
  return name
}

// Claude Code's tool names replace anything outside [A-Za-z0-9_-] in the server name with "_"
const toolPrefixName = (serverName: string): string => serverName.replace(/[^A-Za-z0-9_-]/g, '_')

export const parseLovableServer = (mcpList: string): string | null => {
  for (const line of mcpList.split(/\r?\n/)) {
    // "<name>: <url or command> ... - <status>"
    const match = /^(.+?):\s+\S/.exec(line)
    if (match?.[1] && /lovable/i.test(line)) return toolPrefixName(match[1])
  }
  return null
}

export const sessionInstructions = (briefFile: string, server: string, workspaceId?: string): string => `Create one Lovable project from a site brief, using only the ${server} MCP tools. Do nothing else: no file edits, no other tools, no follow-up messages to Lovable.

1. Read the brief: ${briefFile}
2. Call mcp__${server}__create_project with initial_message set to the brief's full text, exactly as written (no summarizing, no edits)${workspaceId ? ` and workspace_id "${workspaceId}"` : ''}. Leave wait unset. If it returns available_workspaces instead of a project, call it again with the first workspace that can create projects.
3. Call mcp__${server}__get_project with the new project's id.
4. End your reply with exactly one line, and nothing after it:
${RESULT_PREFIX} {"projectId": "<id>", "editorUrl": "<editor_url or null>", "previewUrl": "<preview_url or null>"}
If a step fails, end with: ${RESULT_PREFIX} {"error": "<what failed>"}`

/** Pulls the LOVABLE_RESULT line out of the session's final text. */
export const parseSessionResult = (text: string): LovableProject => {
  const line = text.split(/\r?\n/).reverse().find((l) => l.trim().startsWith(RESULT_PREFIX))
  if (!line) throw new Error('the Claude session ended without a LOVABLE_RESULT line')
  const parsed = JSON.parse(line.trim().slice(RESULT_PREFIX.length)) as Partial<LovableProject> & { error?: string }
  if (parsed.error) throw new Error(`Lovable: ${parsed.error}`)
  if (!parsed.projectId) throw new Error('LOVABLE_RESULT has no projectId')
  return { projectId: parsed.projectId, editorUrl: parsed.editorUrl ?? null, previewUrl: parsed.previewUrl ?? null }
}

/** Creates the Lovable project through a `claude -p` session. Throws when the session or Lovable fails. */
export const createLovableProject = async (brief: string, verbose = false): Promise<LovableProject> => {
  const server = await findLovableServer()
  const briefFile = join(tmpdir(), `modernizer-lovable-brief-${Date.now()}.md`)
  writeFileSync(briefFile, brief)
  const workspaceId = process.env['LOVABLE_WORKSPACE_ID']
  if (verbose) process.stdout.write(`  Lovable MCP server: ${server}, brief: ${briefFile}\n`)
  // The instructions go in on stdin, so neither they nor the brief ever hit a command-line length limit
  const out = await run(
    'claude',
    ['-p', '--output-format', 'json', '--allowedTools', `mcp__${server}`, 'Read'],
    sessionInstructions(briefFile.replace(/\\/g, '/'), server, workspaceId)
  )
  const { result } = JSON.parse(out) as { result?: string }
  return parseSessionResult(result ?? '')
}
