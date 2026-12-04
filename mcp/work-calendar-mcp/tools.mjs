const ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/
const STAFF_ID_PATTERN = /^staff-[A-Za-z0-9_-]{1,64}$/
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const PATCH_ACTIONS = new Set(['replace_assignee', 'update_window', 'cancel_shift'])
const PROJECT_MUTATIONS = new Set(['create_project', 'update_project', 'delete_projects'])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isValidDate(value) {
  if (typeof value !== 'string') return false
  const match = DATE_PATTERN.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  )
}

function localError(error, message) {
  return { ok: false, status: 0, error, message }
}

function validateSchedulePatchArgs(args) {
  if (!isPlainObject(args)) {
    return localError('INVALID_ARGUMENTS', 'Arguments must be an object.')
  }
  if (typeof args.expectedRevision !== 'string' || !args.expectedRevision.trim()) {
    return localError(
      'EXPECTED_REVISION_REQUIRED',
      'expectedRevision is required; read the latest schedule or workspace revision first.',
    )
  }
  if (!Array.isArray(args.patches) || !args.patches.length || args.patches.length > 20) {
    return localError('INVALID_PATCH', 'patches must be a non-empty array with at most 20 items.')
  }

  const seenShiftIds = new Set()
  for (const patch of args.patches) {
    if (
      !isPlainObject(patch) ||
      !PATCH_ACTIONS.has(String(patch.action)) ||
      typeof patch.shift_id !== 'string' ||
      !ID_PATTERN.test(patch.shift_id) ||
      seenShiftIds.has(patch.shift_id) ||
      !isPlainObject(patch.old) ||
      !isPlainObject(patch.new)
    ) {
      return localError(
        'INVALID_PATCH',
        'Each patch requires a unique shift_id, allowed action, old precondition, and new payload.',
      )
    }

    const old = patch.old
    const next = patch.new
    if (
      typeof old.person_id !== 'string' ||
      !STAFF_ID_PATTERN.test(old.person_id) ||
      (old.role !== 'manager' && old.role !== 'worker') ||
      typeof old.trade_tag !== 'string' ||
      !isValidDate(old.start_date) ||
      !isValidDate(old.end_date) ||
      old.start_date > old.end_date
    ) {
      return localError(
        'INVALID_PATCH',
        'patch.old must include valid anonymous staff person_id, role, trade_tag, start_date, and end_date.',
      )
    }

    if (
      patch.action === 'replace_assignee' &&
      (Object.keys(next).length !== 1 ||
        typeof next.person_id !== 'string' ||
        !STAFF_ID_PATTERN.test(next.person_id))
    ) {
      return localError(
        'INVALID_PATCH',
        'replace_assignee requires patch.new to contain only a valid staff- person_id.',
      )
    }
    if (
      patch.action === 'update_window' &&
      (Object.keys(next).length !== 2 ||
        !isValidDate(next.start_date) ||
        !isValidDate(next.end_date) ||
        next.start_date > next.end_date)
    ) {
      return localError(
        'INVALID_PATCH',
        'update_window requires patch.new to contain only valid start_date and end_date.',
      )
    }
    if (patch.action === 'cancel_shift' && Object.keys(next).length !== 0) {
      return localError('INVALID_PATCH', 'cancel_shift requires patch.new to be an empty object {}.')
    }

    seenShiftIds.add(patch.shift_id)
  }

  return null
}

function validateProjectMutationPayload(args) {
  if (!isPlainObject(args) || !PROJECT_MUTATIONS.has(String(args.mutation))) {
    return localError(
      'INVALID_MUTATION',
      'mutation must be one of create_project, update_project, or delete_projects.',
    )
  }

  if (args.mutation === 'delete_projects') {
    if (
      !Array.isArray(args.deleteProjectIds) ||
      !args.deleteProjectIds.length ||
      !args.deleteProjectIds.every((id) => typeof id === 'string' && ID_PATTERN.test(id))
    ) {
      return localError(
        'INVALID_DELETE_REQUEST',
        'delete_projects requires a non-empty deleteProjectIds array of valid project IDs.',
      )
    }
    const unique = new Set(args.deleteProjectIds)
    if (unique.size !== args.deleteProjectIds.length) {
      return localError('INVALID_DELETE_REQUEST', 'deleteProjectIds must not contain duplicates.')
    }
    return null
  }

  const project = args.project
  if (
    !isPlainObject(project) ||
    typeof project.id !== 'string' ||
    !ID_PATTERN.test(project.id) ||
    typeof project.name !== 'string' ||
    !project.name.trim() ||
    !isValidDate(project.startDate) ||
    !isValidDate(project.endDate) ||
    project.startDate > project.endDate ||
    !Array.isArray(project.assignments)
  ) {
    return localError(
      'INVALID_PROJECT',
      'project requires id, name, valid startDate/endDate, and assignments array.',
    )
  }
  return null
}

const PATCH_ITEM_SCHEMA = {
  type: 'object',
  required: ['action', 'shift_id', 'old', 'new'],
  properties: {
    action: {
      type: 'string',
      enum: ['replace_assignee', 'update_window', 'cancel_shift'],
    },
    shift_id: {
      type: 'string',
      description: 'Existing assignment/shift stable ID.',
    },
    old: {
      type: 'object',
      required: ['person_id', 'role', 'trade_tag', 'start_date', 'end_date'],
      properties: {
        person_id: { type: 'string', description: 'Anonymous staff- ID.' },
        role: { type: 'string', enum: ['manager', 'worker'] },
        trade_tag: { type: 'string' },
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        end_date: { type: 'string', description: 'YYYY-MM-DD' },
      },
    },
    new: {
      type: 'object',
      description:
        'replace_assignee: { person_id }; update_window: { start_date, end_date }; cancel_shift: {}.',
    },
  },
}

const PROJECT_OBJECT_SCHEMA = {
  type: 'object',
  required: ['id', 'name', 'startDate', 'endDate', 'assignments'],
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    startDate: { type: 'string', description: 'YYYY-MM-DD' },
    endDate: { type: 'string', description: 'YYYY-MM-DD' },
    assignments: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'personId', 'role', 'trade', 'segmentStart', 'segmentEnd', 'note'],
        properties: {
          id: { type: 'string' },
          personId: { type: 'string', description: 'Anonymous staff- ID.' },
          role: { type: 'string', enum: ['manager', 'worker'] },
          trade: { type: 'string' },
          segmentStart: { type: 'string', description: 'YYYY-MM-DD' },
          segmentEnd: { type: 'string', description: 'YYYY-MM-DD' },
          note: { type: 'string' },
        },
      },
    },
    managerIds: { type: 'array', items: { type: 'string' } },
    workerIds: { type: 'array', items: { type: 'string' } },
    managerEnabled: { type: 'boolean' },
    workerEnabled: { type: 'boolean' },
  },
}

export const TOOL_DEFINITIONS = [
  {
    name: 'read_workspace',
    description:
      'Read projects (optionally filtered by projectId or date range), pseudonymous staff roster (managers/workers), current workspace revision, and caller capabilities.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional single project ID filter.' },
        start: { type: 'string', description: 'Optional inclusive start date (YYYY-MM-DD).' },
        end: { type: 'string', description: 'Optional inclusive end date (YYYY-MM-DD).' },
      },
    },
  },
  {
    name: 'read_schedule',
    description:
      'Read scoped normalized shifts and minimal requested staff records for a date range, returning the current workspace revision. Prefer this before creating delta patches.',
    inputSchema: {
      type: 'object',
      required: ['start', 'end'],
      properties: {
        start: { type: 'string', description: 'Inclusive start date (YYYY-MM-DD).' },
        end: { type: 'string', description: 'Inclusive end date (YYYY-MM-DD).' },
        personIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of anonymous staff- IDs to inspect.',
        },
      },
    },
  },
  {
    name: 'preview_schedule_patch',
    description:
      'Dry-run validate one or more delta schedule patches (replace_assignee, update_window, cancel_shift) against server conflict rules and preconditions without writing.',
    inputSchema: {
      type: 'object',
      required: ['expectedRevision', 'patches'],
      properties: {
        expectedRevision: { type: 'string', description: 'Latest workspace revision from read.' },
        patches: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: PATCH_ITEM_SCHEMA,
        },
      },
    },
  },
  {
    name: 'apply_schedule_patch',
    description:
      'Atomically apply validated delta schedule patches after preview and explicit user confirmation. Refuses to write unless userConfirmed is true.',
    inputSchema: {
      type: 'object',
      required: ['expectedRevision', 'patches', 'userConfirmed'],
      properties: {
        expectedRevision: { type: 'string', description: 'Latest workspace revision from read.' },
        patches: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: PATCH_ITEM_SCHEMA,
        },
        userConfirmed: {
          type: 'boolean',
          description:
            'Must be true ONLY after showing the previewed change summary and receiving explicit confirmation from the user.',
        },
      },
    },
  },
  {
    name: 'preview_project_mutation',
    description:
      'Dry-run validate creating, updating, or deleting projects without writing to the database.',
    inputSchema: {
      type: 'object',
      required: ['mutation'],
      properties: {
        mutation: {
          type: 'string',
          enum: ['create_project', 'update_project', 'delete_projects'],
        },
        project: PROJECT_OBJECT_SCHEMA,
        deleteProjectIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Required non-empty list of project IDs when mutation is delete_projects.',
        },
      },
    },
  },
  {
    name: 'apply_project_mutation',
    description:
      'Atomically create, update, or delete projects after preview and explicit user confirmation. Refuses to write unless userConfirmed is true.',
    inputSchema: {
      type: 'object',
      required: ['mutation', 'expectedRevision', 'userConfirmed'],
      properties: {
        mutation: {
          type: 'string',
          enum: ['create_project', 'update_project', 'delete_projects'],
        },
        expectedRevision: { type: 'string', description: 'Latest workspace revision from read.' },
        project: PROJECT_OBJECT_SCHEMA,
        deleteProjectIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Required non-empty list of project IDs when mutation is delete_projects.',
        },
        userConfirmed: {
          type: 'boolean',
          description:
            'Must be true ONLY after showing the previewed change summary and receiving explicit confirmation from the user.',
        },
      },
    },
  },
]

export async function executeTool(name, args, client) {
  const input = isPlainObject(args) ? args : {}

  switch (name) {
    case 'read_workspace': {
      const scope = {}
      if (input.projectId !== undefined) {
        if (typeof input.projectId !== 'string' || !ID_PATTERN.test(input.projectId)) {
          return localError('INVALID_SCOPE', 'projectId must match ^[A-Za-z0-9_-]{1,96}$.')
        }
        scope.projectId = input.projectId
      }
      if (input.start !== undefined || input.end !== undefined) {
        if (!isValidDate(input.start) || !isValidDate(input.end) || input.start > input.end) {
          return localError(
            'INVALID_SCOPE',
            'When filtering by date, both start and end must be valid YYYY-MM-DD dates with start <= end.',
          )
        }
        scope.start = input.start
        scope.end = input.end
      }
      return client.readWorkspace(scope)
    }

    case 'read_schedule': {
      if (!isValidDate(input.start) || !isValidDate(input.end) || input.start > input.end) {
        return localError(
          'INVALID_SCOPE',
          'start and end must be valid YYYY-MM-DD dates with start <= end.',
        )
      }
      const personIds = input.personIds === undefined ? [] : input.personIds
      if (
        !Array.isArray(personIds) ||
        personIds.some((id) => typeof id !== 'string' || !STAFF_ID_PATTERN.test(id))
      ) {
        return localError(
          'INVALID_SCOPE',
          'personIds must be an array of anonymous staff- IDs.',
        )
      }
      return client.readSchedule({ personIds, start: input.start, end: input.end })
    }

    case 'preview_schedule_patch': {
      const validationError = validateSchedulePatchArgs(input)
      if (validationError) return validationError
      return client.previewSchedulePatch({
        expectedRevision: input.expectedRevision,
        patches: input.patches,
      })
    }

    case 'apply_schedule_patch': {
      if (input.userConfirmed !== true) {
        return localError(
          'CONFIRMATION_REQUIRED',
          'Cannot write schedule patch without userConfirmed: true. Preview and ask the user to confirm first.',
        )
      }
      const validationError = validateSchedulePatchArgs(input)
      if (validationError) return validationError
      return client.applySchedulePatch({
        expectedRevision: input.expectedRevision,
        patches: input.patches,
      })
    }

    case 'preview_project_mutation': {
      const validationError = validateProjectMutationPayload(input)
      if (validationError) return validationError
      return client.previewProjectMutation({
        mutation: input.mutation,
        project: input.project,
        deleteProjectIds: input.deleteProjectIds,
      })
    }

    case 'apply_project_mutation': {
      if (input.userConfirmed !== true) {
        return localError(
          'CONFIRMATION_REQUIRED',
          'Cannot apply project mutation without userConfirmed: true. Preview and ask the user to confirm first.',
        )
      }
      if (typeof input.expectedRevision !== 'string' || !input.expectedRevision.trim()) {
        return localError(
          'EXPECTED_REVISION_REQUIRED',
          'expectedRevision is required; read the latest workspace revision first.',
        )
      }
      const validationError = validateProjectMutationPayload(input)
      if (validationError) return validationError
      return client.applyProjectMutation({
        mutation: input.mutation,
        expectedRevision: input.expectedRevision,
        project: input.project,
        deleteProjectIds: input.deleteProjectIds,
      })
    }

    default:
      return localError('UNKNOWN_TOOL', `Unknown tool: ${name}`)
  }
}
