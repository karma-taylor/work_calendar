const DEFAULT_TIMEOUT_MS = 15000
const EVALUATION_CASE_PATTERN = /^[a-z0-9][a-z0-9-]{0,95}$/

export function redactSecret(text, secret) {
  const source = String(text ?? '')
  if (!secret) return source
  return source.split(secret).join('[REDACTED]')
}

export function loadConfig(env = process.env) {
  const rawUrl = (env.WORK_CALENDAR_API_URL || '').trim().replace(/\/+$/, '')
  const keyId = (env.WORK_CALENDAR_API_KEY_ID || '').trim()
  const apiKey = (env.WORK_CALENDAR_API_KEY || '').trim()
  const rawEvalCaseId = (env.WORK_CALENDAR_EVALUATION_CASE_ID || '').trim()
  const timeoutMs = Number(env.WORK_CALENDAR_TIMEOUT_MS || DEFAULT_TIMEOUT_MS)

  if (!rawUrl || !keyId || !apiKey) {
    throw new Error(
      'CONFIG_MISSING: WORK_CALENDAR_API_URL, WORK_CALENDAR_API_KEY_ID, and WORK_CALENDAR_API_KEY are required.',
    )
  }

  let parsedUrl
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    throw new Error('CONFIG_INVALID: WORK_CALENDAR_API_URL must be a valid http(s) URL.')
  }
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error('CONFIG_INVALID: WORK_CALENDAR_API_URL must use http or https.')
  }

  return {
    apiUrl: rawUrl,
    keyId,
    apiKey,
    evaluationCaseId: EVALUATION_CASE_PATTERN.test(rawEvalCaseId) ? rawEvalCaseId : null,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
  }
}

export function createWorkCalendarClient(config, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('RUNTIME_UNSUPPORTED: global fetch is required (Node.js 18+).')
  }

  async function request({ method, path = '', query = null, body = undefined }) {
    const url = new URL(`${config.apiUrl}${path}`)
    if (query) {
      for (const [key, value] of query) {
        url.searchParams.append(key, value)
      }
    }

    const headers = {
      'x-work-calendar-key-id': config.keyId,
      'x-work-calendar-key': config.apiKey,
    }
    if (config.evaluationCaseId) {
      headers['x-work-calendar-evaluation-case-id'] = config.evaluationCaseId
    }
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.timeoutMs)

    try {
      const response = await fetchImpl(url.toString(), {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })

      const rawText = await response.text()
      let parsed = null
      if (rawText) {
        try {
          parsed = JSON.parse(rawText)
        } catch {
          parsed = { raw: redactSecret(rawText.slice(0, 500), config.apiKey) }
        }
      }

      if (!response.ok) {
        const errorCode =
          parsed && typeof parsed === 'object' && typeof parsed.error === 'string'
            ? parsed.error
            : `HTTP_${response.status}`
        return {
          ok: false,
          status: response.status,
          error: errorCode,
          revision:
            parsed && typeof parsed === 'object' && typeof parsed.revision === 'string'
              ? parsed.revision
              : null,
          details:
            parsed && typeof parsed === 'object'
              ? JSON.parse(redactSecret(JSON.stringify(parsed), config.apiKey))
              : null,
        }
      }

      return {
        ok: true,
        status: response.status,
        data: parsed,
      }
    } catch (error) {
      const isAbort = error && typeof error === 'object' && error.name === 'AbortError'
      return {
        ok: false,
        status: 0,
        error: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
        message: redactSecret(
          error instanceof Error ? error.message : String(error),
          config.apiKey,
        ),
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    readWorkspace(scope = {}) {
      return request({
        method: 'POST',
        body: { action: 'read', scope },
      })
    },
    readSchedule({ personIds = [], start, end }) {
      const query = [
        ['start', start],
        ['end', end],
        ...personIds.map((id) => ['person_id', id]),
      ]
      return request({
        method: 'GET',
        path: '/schedule',
        query,
      })
    },
    previewSchedulePatch({ expectedRevision, patches }) {
      return request({
        method: 'POST',
        path: '/schedule/preview',
        body: { expectedRevision, patches },
      })
    },
    applySchedulePatch({ expectedRevision, patches }) {
      return request({
        method: 'PATCH',
        path: '/schedule',
        body: { expectedRevision, patches },
      })
    },
    previewProjectMutation({ mutation, project, deleteProjectIds }) {
      const body =
        mutation === 'delete_projects'
          ? { action: 'preview', mutation, deleteProjectIds }
          : { action: 'preview', mutation, project }
      return request({
        method: 'POST',
        body,
      })
    },
    applyProjectMutation({ mutation, expectedRevision, project, deleteProjectIds }) {
      const body =
        mutation === 'delete_projects'
          ? { action: 'delete_projects', expectedRevision, deleteProjectIds }
          : { action: mutation, expectedRevision, project }
      return request({
        method: 'POST',
        body,
      })
    },
  }
}
