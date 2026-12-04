export function hasWorkspaceRevisionChanged(currentRevisions, incoming) {
  if (!incoming || typeof incoming !== 'object') return false
  const currentProjectsRev = currentRevisions?.projectsRevision ?? null
  const currentStaffRev = currentRevisions?.staffRevision ?? null
  const nextProjectsRev = incoming.revision ?? null
  const nextStaffRev = incoming.staffRevision ?? null
  return currentProjectsRev !== nextProjectsRev || currentStaffRev !== nextStaffRev
}

export function evaluateCloudSync({
  currentRevisions,
  incoming,
  isEditing = false,
  selectedProjectId = null,
}) {
  if (!hasWorkspaceRevisionChanged(currentRevisions, incoming)) {
    return { action: 'noop' }
  }

  if (isEditing) {
    return {
      action: 'notify_conflict',
      pendingWorkspace: incoming,
    }
  }

  const nextSelectedProject = selectedProjectId
    ? (incoming.projects || []).find((project) => project.id === selectedProjectId) || null
    : null

  return {
    action: 'apply',
    workspace: incoming,
    nextSelectedProject,
    selectedProjectDeleted: Boolean(selectedProjectId && !nextSelectedProject),
  }
}
