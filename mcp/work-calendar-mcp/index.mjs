#!/usr/bin/env node
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createWorkCalendarClient, loadConfig, redactSecret } from './client.mjs'
import { executeTool, TOOL_DEFINITIONS } from './tools.mjs'

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18'])
const DEFAULT_PROTOCOL_VERSION = '2024-11-05'
const SERVER_INFO = {
  name: 'work-calendar-mcp',
  version: '1.0.0',
}

export function createJsonRpcHandler({ getClient, secret = '' }) {
  return async function handleMessage(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      }
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined
    const method = message.method

    if (method === 'notifications/initialized' || !hasId) {
      return null
    }

    if (method === 'initialize') {
      const requested = message.params?.protocolVersion
      const protocolVersion =
        typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
        },
      }
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id: message.id, result: {} }
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: { tools: TOOL_DEFINITIONS },
      }
    }

    if (method === 'tools/call') {
      const toolName = message.params?.name
      const toolArgs = message.params?.arguments ?? {}
      if (typeof toolName !== 'string' || !toolName) {
        return {
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32602, message: 'Missing tool name' },
        }
      }

      try {
        const client = getClient()
        const result = await executeTool(toolName, toolArgs, client)
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            isError: !result.ok,
          },
        }
      } catch (error) {
        const safeMessage = redactSecret(
          error instanceof Error ? error.message : String(error),
          secret,
        )
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { ok: false, error: 'MCP_SERVER_ERROR', message: safeMessage },
                  null,
                  2,
                ),
              },
            ],
            isError: true,
          },
        }
      }
    }

    return {
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    }
  }
}

export function startStdioServer(env = process.env) {
  let cachedClient = null
  const secret = (env.WORK_CALENDAR_API_KEY || '').trim()
  const getClient = () => {
    if (!cachedClient) {
      cachedClient = createWorkCalendarClient(loadConfig(env))
    }
    return cachedClient
  }

  const handleMessage = createJsonRpcHandler({ getClient, secret })
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })

  const writeResponse = (response) => {
    if (response !== null && response !== undefined) {
      process.stdout.write(`${JSON.stringify(response)}\n`)
    }
  }

  let queue = Promise.resolve()
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    queue = queue.then(async () => {
      let parsed
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        writeResponse({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        })
        return
      }
      try {
        const response = await handleMessage(parsed)
        writeResponse(response)
      } catch (error) {
        process.stderr.write(
          `[work-calendar-mcp] unhandled error: ${redactSecret(
            error instanceof Error ? error.message : String(error),
            secret,
          )}\n`,
        )
      }
    })
  })

  rl.on('close', () => {
    queue.finally(() => process.exit(0))
  })
}

function isDirectExecution() {
  if (!process.argv[1]) return false
  const currentFile = path.resolve(fileURLToPath(import.meta.url))
  const invokedFile = path.resolve(process.argv[1])
  if (process.platform === 'win32') {
    return currentFile.toLowerCase() === invokedFile.toLowerCase()
  }
  return currentFile === invokedFile
}

if (isDirectExecution()) {
  startStdioServer()
}
