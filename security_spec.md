# SAKHI Firestore Security Specification

## 1. Data Invariants
1. **Strict Ownership & PII Isolation**: Every user profile (`/users/{userId}`), subcollection (`/contacts`, `/journeys`, `/feedback`, `/sosLogs`), and top-level emergency collection (`/emergencyContacts`, `/journeys`, `/journeyEvents`, `/emergencyAlerts`, `/notificationLogs`) belongs exclusively to its `ownerId` matching `request.auth.uid` with `request.auth.token.email_verified == true`. Blanket reads and cross-user list queries are forbidden.
2. **Master Gate & Parent Existence**: Subcollections require `/users/{userId}` to exist. `notificationLogs` creation requires the parent `/emergencyAlerts/{alertId}` to exist (via `existsAfter` / `getAfter`) and belong to `request.auth.uid`. `journeyEvents` with a non-empty `journeyId` require the referenced journey to exist and belong to `request.auth.uid`.
3. **E.164 & Role Integrity on Emergency Contacts**: `/emergencyContacts` enforces E.164 phone formatting (`^\+[1-9]\d{7,14}$`) and explicit `contactRole` (`primary`, `secondary`, `other`).
4. **Immutable Ownership & Temporal Integrity**: `uid`/`ownerId`, `idempotencyKey`, and `createdAt`/`startedAt` cannot be modified after creation; server timestamps (`request.time`) are mandatory on creation and updates.
5. **Terminal State Locking**: Journeys in `completed`, `sos_triggered`, or `cancelled` states cannot be mutated back to `active` or edited afterward. Delivered or simulated alerts (`delivered`, `simulated`) cannot revert to `created` or `dispatching`.
6. **Strict Schema Keys & Array Bounds**: Every write validates `hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update, string length and coordinate bounds, and `statusHistory` list bounds (`1 <= size <= 15`, map elements).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Profile Read**: `GET /users/alice` with `request.auth == null`.
2. **Cross-User Emergency Contact Read**: `GET /emergencyContacts/c1` (owned by `alice`) authenticated as `bob`.
3. **Unverified Email Write**: `CREATE /emergencyAlerts/al_1` with `email_verified == false`.
4. **Shadow Field Injection on Alert**: `CREATE /emergencyAlerts/al_1` including `{ adminOverride: true }`.
5. **Identity Spoofing on Emergency Contact**: `CREATE /emergencyContacts/c1` by `alice` with `{ ownerId: "bob" }`.
6. **ID Poisoning**: `CREATE /emergencyAlerts/invalid$$id` or a 300-character document ID.
7. **Timestamp Forgery**: `CREATE /emergencyAlerts/al_1` with client-backdated `createdAt` instead of `request.time`.
8. **Orphaned Notification Log**: `CREATE /notificationLogs/nl_1` referencing non-existent `alertId: "fake_alert"`.
9. **Terminal State Reversal**: `UPDATE /journeys/jr_1` (where `status == "completed"`) attempting to change `status` back to `"active"`.
10. **Value Poisoning & Non-E.164 Phone**: `UPDATE /emergencyContacts/c1` setting `phone` to `"not-a-phone"` or a 500-character string.
11. **Wildcard Cross-User List**: `LIST /emergencyAlerts` without `ownerId == request.auth.uid` filter (or listing another user's alerts).
12. **Status History Array Overflow**: `UPDATE /notificationLogs/nl_1` setting `statusHistory` to 20 entries (> 15 cap) or injecting immutable field changes (`ownerId` / `alertId`).
