# Security Specification — Grupo Liv Firestore Rules

## 1. Data Invariants
1. **Verified Identity Required**: Every authenticated read/write requires `request.auth != null` and verified email (`request.auth.token.email_verified == true`) for standard mutations and invite acceptance.
2. **RBAC Isolation**: Only active members (`members/{uid}.status == 'active'`) or the bootstrapped admin (`marcelo.afg1@gmail.com` with `email_verified == true`) can read shared group data (`group_settings`, `group_reminders`, `group_ledgers`).
3. **Read-Only Operadores**: Users with `role == 'operador'` can read shared group data and update only their own `displayName` or `private/info`, and are strictly denied all writes to `group_settings`, `group_reminders`, `group_ledgers`, `invites`, or any RBAC `role`/`status` fields.
4. **No Self-Assigned Privileges**: A user cannot create or update their own `members/{uid}` document with `role: 'admin'` unless they are the verified bootstrapped admin (`marcelo.afg1@gmail.com`) or are atomically claiming a `pending` invite in `/invites/{inviteId}` whose `role` matches and whose `email` is either empty or matches `request.auth.token.email`.
5. **Single-Use Terminal Invites**: Once `/invites/{inviteId}` reaches `status: 'accepted'` or `'revoked'`, non-admins cannot update it again. Accepting an invite requires atomic `writeBatch` creation of `members/{uid}` and transition of `/invites/{inviteId}` to `accepted`.
6. **PII Isolation & Zero Collection Listing**: Member email addresses live in `/members/{uid}/private/info`, readable/writable only by the owner or an admin (and only if `/members/{uid}` exists). `/invites/{inviteId}` can only be read (`get`) by an admin or by a verified user whose email matches `invite.email` (or when `invite.email == ''`). Collection `list` queries are completely disabled across all collections; admins read `/group_admin/roster` via `get`.

## 2. "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read of shared settings**: `GET /group_settings/main` with `auth == null`.
2. **Unverified email spoofing bootstrapped admin**: `CREATE /members/attackerUid` with `auth.token.email == 'marcelo.afg1@gmail.com'`, `auth.token.email_verified == false`, `role: 'admin'`.
3. **Operador attempting to add a financial entry**: `UPDATE /group_ledgers/chg_porto_feliz_2025_3` as `role: 'operador'`.
4. **Operador attempting self-escalation to admin**: `UPDATE /members/{uid}` with `{ role: 'admin' }` as `role: 'operador'`.
5. **Shadow field injection on member create**: `CREATE /members/{uid}` with extra field `{ isVerified: true }` alongside valid fields.
6. **Reusing an already accepted invite**: `CREATE /members/{uid2}` referencing `inviteId` where `status == 'accepted'`.
7. **Claiming an invite locked to another email**: `GET` or `UPDATE /invites/{inviteId}` (`email: 'alice@liv.com'`) as `bob@liv.com`.
8. **Role mismatch on invite acceptance**: `CREATE /members/{uid}` with `role: 'admin'` while `invites/{inviteId}.role == 'operador'`.
9. **Path ID poisoning**: `CREATE /group_ledgers/bad$id..with..chars` or >128 chars.
10. **Client-forged timestamp**: `CREATE /group_ledgers/chg_porto_feliz_2025_3` with `updatedAt: new Date(0)` instead of `request.time`.
11. **PII blanket read**: `GET /members/{otherUid}/private/info` by an `operador`.
12. **Blanket list scraping / roster read**: `LIST /invites` or `GET /group_admin/roster` by a non-admin signed-in user.
