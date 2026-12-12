// Security Rules Verification Specification for SAKHI (Phase 3)
// Verifies the Dirty Dozen adversarial payloads against firestore.rules invariants.

export const DIRTY_DOZEN_CHECKS = [
  { id: 1, name: 'Unauthenticated Profile Read', path: '/users/alice', operation: 'get', expected: 'PERMISSION_DENIED' },
  { id: 2, name: 'Cross-User Emergency Contact Read', path: '/emergencyContacts/c1', operation: 'get', actor: 'bob', expected: 'PERMISSION_DENIED' },
  { id: 3, name: 'Unverified Email Emergency Alert Write', path: '/emergencyAlerts/al_1', operation: 'create', emailVerified: false, expected: 'PERMISSION_DENIED' },
  { id: 4, name: 'Shadow Field Injection on Alert', path: '/emergencyAlerts/al_1', operation: 'create', payload: { adminOverride: true }, expected: 'PERMISSION_DENIED' },
  { id: 5, name: 'Identity Spoofing on Emergency Contact', path: '/emergencyContacts/c1', operation: 'create', payload: { ownerId: 'bob' }, expected: 'PERMISSION_DENIED' },
  { id: 6, name: 'ID Poisoning on Emergency Alert', path: '/emergencyAlerts/invalid$$id', operation: 'create', expected: 'PERMISSION_DENIED' },
  { id: 7, name: 'Timestamp Forgery on Emergency Alert', path: '/emergencyAlerts/al_1', operation: 'create', payload: { createdAt: '2020-01-01T00:00:00Z' }, expected: 'PERMISSION_DENIED' },
  { id: 8, name: 'Orphaned Notification Log', path: '/notificationLogs/nl_1', operation: 'create', payload: { alertId: 'nonexistent' }, expected: 'PERMISSION_DENIED' },
  { id: 9, name: 'Terminal State Reversal on Journey', path: '/journeys/jr_1', operation: 'update', payload: { status: 'active' }, expected: 'PERMISSION_DENIED' },
  { id: 10, name: 'Invalid E.164 Phone on Emergency Contact', path: '/emergencyContacts/c1', operation: 'update', payload: { phone: 'not-a-phone' }, expected: 'PERMISSION_DENIED' },
  { id: 11, name: 'Unscoped Collection List on Emergency Alerts', path: '/emergencyAlerts', operation: 'list', expected: 'PERMISSION_DENIED' },
  { id: 12, name: 'Notification Log Status History Overflow', path: '/notificationLogs/nl_1', operation: 'update', payload: { statusHistoryLength: 20 }, expected: 'PERMISSION_DENIED' },
];
