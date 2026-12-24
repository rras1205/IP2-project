const FILTER_CONDITIONS = Object.freeze({
  all: () => ({ sql: "", params: [] }),
  mine: (userId) => ({ sql: "incidents.assigned_to = ?", params: [userId] }),
  unassigned: () => ({ sql: "incidents.assigned_to IS NULL", params: [] }),
  open: () => ({ sql: "incidents.status <> 'Resolved'", params: [] }),
  pending: (userId) => ({
    sql: `incidents.status = 'Escalation Requested'
      AND EXISTS (
        SELECT 1 FROM incident_escalations
        WHERE incident_escalations.incident_id = incidents.id
          AND incident_escalations.status = 'Requested'
          AND (
            incident_escalations.target_l3_id IS NULL
            OR incident_escalations.target_l3_id = ?
          )
      )`,
    params: [userId],
  }),
});

export function normalizeIncidentAssignmentFilter(value) {
  return Object.hasOwn(FILTER_CONDITIONS, value) ? value : "all";
}

export function incidentAssignmentCondition(filter, userId) {
  return FILTER_CONDITIONS[normalizeIncidentAssignmentFilter(filter)](userId);
}
