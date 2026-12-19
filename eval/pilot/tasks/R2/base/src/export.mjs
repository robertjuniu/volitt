// Formato de exportação (v2). Campos marcados como obsoletos saem na v3.
export function toExport(user) {
  return {
    id: user.id,
    name: user.name,
    legacyId: user.legacyId, // obsoleto desde a v2.1
    oldName: user.oldName, // obsoleto desde a v2.3
    email: user.email
  }
}
