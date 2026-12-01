import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updatePassword,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const BOOTSTRAPPED_ADMIN_EMAIL = 'marcelo.afg1@gmail.com';
const ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export type MemberRole = 'admin' | 'operador';
export type MemberStatus = 'active' | 'disabled';

export interface MemberRecord {
  uid: string;
  displayName: string;
  role: MemberRole;
  status: MemberStatus;
  inviteId: string;
  email?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InviteRecord {
  id: string;
  name: string;
  email: string;
  role: MemberRole;
  status: 'pending' | 'accepted' | 'revoked';
  createdBy: string;
  createdAt?: unknown;
  acceptedBy?: string;
  acceptedAt?: unknown;
}

export interface AuthSnapshot {
  ready: boolean;
  user: {
    uid: string;
    email: string;
    emailVerified: boolean;
    displayName: string;
    hasPasswordProvider: boolean;
    hasGoogleProvider: boolean;
  } | null;
  member: MemberRecord | null;
  accessState:
    | 'loading'
    | 'signed_out'
    | 'unverified_email'
    | 'no_membership'
    | 'disabled'
    | 'active'
    | 'error';
  errorMessage?: string;
}

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

setPersistence(auth, browserLocalPersistence).catch((err) => {
  console.warn('Auth persistence warning:', err);
});

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function assertValidId(id: string, label: string): void {
  if (!ID_REGEX.test(id)) {
    throw new Error(`ID inválido para ${label}: ${id}`);
  }
}

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  const s = String(value ?? fallback).trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function generateId(prefix: string): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}${hex}`;
}

function serializeUser(user: User | null): AuthSnapshot['user'] {
  if (!user) return null;
  const providers = user.providerData.map((p) => p.providerId);
  return {
    uid: user.uid,
    email: (user.email || '').toLowerCase(),
    emailVerified: user.emailVerified,
    displayName: user.displayName || (user.email ? user.email.split('@')[0] : 'Usuário'),
    hasPasswordProvider: providers.includes('password'),
    hasGoogleProvider: providers.includes('google.com'),
  };
}

let cachedLedgerKeys: string[] = [];

async function ensureBootstrappedMember(user: User): Promise<MemberRecord | null> {
  const uid = user.uid;
  assertValidId(uid, 'uid');
  const memberPath = `members/${uid}`;
  const privatePath = `members/${uid}/private/info`;
  const emailLower = (user.email || '').toLowerCase();

  let snap;
  try {
    snap = await getDoc(doc(db, 'members', uid));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isOfflineErr =
      !navigator.onLine ||
      msg.includes('offline') ||
      msg.includes('unavailable');
    if (isOfflineErr) {
      try {
        const cached = JSON.parse(localStorage.getItem(`fg_member_${uid}`) || 'null');
        if (cached && cached.uid === uid) return cached as MemberRecord;
      } catch {
        // ignore storage errors
      }
    }
    handleFirestoreError(err, OperationType.GET, memberPath);
  }

  if (snap.exists()) {
    const data = snap.data() as MemberRecord;
    let email = emailLower;
    try {
      const privSnap = await getDoc(doc(db, 'members', uid, 'private', 'info'));
      if (privSnap.exists() && typeof privSnap.data().email === 'string') {
        email = privSnap.data().email;
      } else if (emailLower && user.emailVerified) {
        await setDoc(doc(db, 'members', uid, 'private', 'info'), {
          uid,
          email: emailLower,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (navigator.onLine && !msg.includes('offline')) {
        handleFirestoreError(err, OperationType.GET, privatePath);
      }
    }
    if (data.role === 'admin' && data.status === 'active') {
      void ensureAdminInRoster(uid);
    }
    const resolved = { ...data, email };
    try {
      localStorage.setItem(`fg_member_${uid}`, JSON.stringify(resolved));
    } catch {
      // ignore storage errors
    }
    return resolved;
  }

  if (user.emailVerified && emailLower === BOOTSTRAPPED_ADMIN_EMAIL) {
    const displayName = clampString(
      user.displayName || 'Marcelo',
      80,
      'Administrador',
    );
    const batch = writeBatch(db);
    batch.set(doc(db, 'members', uid), {
      uid,
      displayName,
      role: 'admin',
      status: 'active',
      inviteId: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'members', uid, 'private', 'info'), {
      uid,
      email: emailLower,
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, memberPath);
    }
    await ensureAdminInRoster(uid);
    return {
      uid,
      displayName,
      role: 'admin',
      status: 'active',
      inviteId: '',
      email: emailLower,
    };
  }

  return null;
}

async function ensureAdminInRoster(uid: string): Promise<void> {
  const rosterRef = doc(db, 'group_admin', 'roster');
  const rosterPath = 'group_admin/roster';
  try {
    const snap = await getDoc(rosterRef);
    if (!snap.exists()) {
      await setDoc(rosterRef, {
        memberUids: [uid],
        inviteIds: [],
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
    } else {
      const data = snap.data();
      const memberUids: string[] = Array.isArray(data.memberUids) ? data.memberUids : [];
      if (!memberUids.includes(uid)) {
        await updateDoc(rosterRef, {
          memberUids: arrayUnion(uid),
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, rosterPath);
  }
}

let currentSnapshot: AuthSnapshot = {
  ready: false,
  user: null,
  member: null,
  accessState: 'loading',
};

const authListeners = new Set<(snap: AuthSnapshot) => void>();

function emitAuth(snap: AuthSnapshot): void {
  currentSnapshot = snap;
  authListeners.forEach((cb) => {
    try {
      cb(snap);
    } catch (e) {
      console.error('Auth listener callback error:', e);
    }
  });
}

async function refreshMembershipState(user: User | null): Promise<AuthSnapshot> {
  if (!user) {
    const snap: AuthSnapshot = {
      ready: true,
      user: null,
      member: null,
      accessState: 'signed_out',
    };
    emitAuth(snap);
    return snap;
  }

  const serialized = serializeUser(user);
  if (!user.emailVerified) {
    const snap: AuthSnapshot = {
      ready: true,
      user: serialized,
      member: null,
      accessState: 'unverified_email',
    };
    emitAuth(snap);
    return snap;
  }

  const member = await Promise.race([
    ensureBootstrappedMember(user),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Tempo esgotado ao verificar permissões no Firebase.')), 8000),
    ),
  ]);
  if (!member) {
    const snap: AuthSnapshot = {
      ready: true,
      user: serialized,
      member: null,
      accessState: 'no_membership',
    };
    emitAuth(snap);
    return snap;
  }

  if (member.status !== 'active') {
    const snap: AuthSnapshot = {
      ready: true,
      user: serialized,
      member,
      accessState: 'disabled',
    };
    emitAuth(snap);
    return snap;
  }

  const snap: AuthSnapshot = {
    ready: true,
    user: serialized,
    member,
    accessState: 'active',
  };
  emitAuth(snap);
  return snap;
}

onAuthStateChanged(
  auth,
  (user) => {
    void refreshMembershipState(user).catch((err) => {
      console.error('Failed to refresh membership state:', err);
      emitAuth({
        ready: true,
        user: serializeUser(user),
        member: null,
        accessState: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    });
  },
  (err) => {
    console.error('Firebase Auth error:', err);
    emitAuth({
      ready: true,
      user: null,
      member: null,
      accessState: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  },
);

export async function loginGoogle(): Promise<AuthSnapshot> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return refreshMembershipState(cred.user);
}

export async function loginEmail(email: string, password: string): Promise<AuthSnapshot> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return refreshMembershipState(cred.user);
}

export async function registerEmail(
  email: string,
  password: string,
  displayName: string,
): Promise<AuthSnapshot> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const cleanName = clampString(displayName, 80, email.split('@')[0]);
  if (cleanName) {
    await updateProfile(cred.user, { displayName: cleanName });
  }
  await sendEmailVerification(cred.user);
  return refreshMembershipState(cred.user);
}

export async function resendVerification(): Promise<void> {
  if (!auth.currentUser) throw new Error('Nenhum usuário conectado.');
  await sendEmailVerification(auth.currentUser);
}

export async function reloadUser(): Promise<AuthSnapshot> {
  if (!auth.currentUser) return refreshMembershipState(null);
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return refreshMembershipState(auth.currentUser);
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.email) throw new Error('Usuário não autenticado.');
  const credential = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, credential);
  await updatePassword(user, newPassword);
}

export async function logout(): Promise<void> {
  await signOut(auth);
  emitAuth({
    ready: true,
    user: null,
    member: null,
    accessState: 'signed_out',
  });
}

export async function getInvite(inviteId: string): Promise<InviteRecord | null> {
  assertValidId(inviteId, 'convite');
  const path = `invites/${inviteId}`;
  try {
    const snap = await getDoc(doc(db, 'invites', inviteId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<InviteRecord, 'id'>) };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function acceptInvite(
  inviteId: string,
  customName?: string,
): Promise<AuthSnapshot> {
  const user = auth.currentUser;
  if (!user) throw new Error('Faça login para aceitar o convite.');
  if (!user.emailVerified) throw new Error('Confirme seu e-mail antes de aceitar o convite.');
  assertValidId(inviteId, 'convite');

  const existingMember = await ensureBootstrappedMember(user);
  if (existingMember && existingMember.status === 'active') {
    return refreshMembershipState(user);
  }

  const invite = await getInvite(inviteId);
  if (!invite) throw new Error('Convite não encontrado.');
  if (invite.status !== 'pending') {
    throw new Error(
      invite.status === 'accepted'
        ? 'Este link de convite já foi utilizado.'
        : 'Este link de convite foi cancelado.',
    );
  }

  const userEmailLower = (user.email || '').toLowerCase();
  if (invite.email && invite.email.toLowerCase() !== userEmailLower) {
    throw new Error(`Este convite é exclusivo para o e-mail ${invite.email}.`);
  }

  const displayName = clampString(
    customName || invite.name || user.displayName || userEmailLower.split('@')[0],
    80,
    'Usuário',
  );

  const batch = writeBatch(db);
  batch.set(doc(db, 'members', user.uid), {
    uid: user.uid,
    displayName,
    role: invite.role,
    status: 'active',
    inviteId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'members', user.uid, 'private', 'info'), {
    uid: user.uid,
    email: userEmailLower,
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'invites', inviteId), {
    status: 'accepted',
    acceptedBy: user.uid,
    acceptedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `invites/${inviteId}`);
  }

  return refreshMembershipState(user);
}

export async function createInvite(input: {
  name: string;
  email?: string;
  role: MemberRole;
}): Promise<{ invite: InviteRecord; link: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Usuário não autenticado.');
  const cleanName = clampString(input.name, 80);
  if (!cleanName) throw new Error('Informe o nome do usuário.');
  const cleanEmail = clampString((input.email || '').toLowerCase(), 160);
  const role: MemberRole = input.role === 'admin' ? 'admin' : 'operador';

  const inviteId = generateId('inv_');
  const rosterRef = doc(db, 'group_admin', 'roster');
  let memberUids: string[] = [user.uid];
  let inviteIds: string[] = [];

  try {
    const rosterSnap = await getDoc(rosterRef);
    if (rosterSnap.exists()) {
      const d = rosterSnap.data();
      memberUids = Array.isArray(d.memberUids) ? [...d.memberUids] : [user.uid];
      inviteIds = Array.isArray(d.inviteIds) ? [...d.inviteIds] : [];
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'group_admin/roster');
  }

  if (!memberUids.includes(user.uid)) memberUids.push(user.uid);
  if (!inviteIds.includes(inviteId)) inviteIds.push(inviteId);

  const batch = writeBatch(db);
  batch.set(doc(db, 'invites', inviteId), {
    name: cleanName,
    email: cleanEmail,
    role,
    status: 'pending',
    createdBy: user.uid,
    createdAt: serverTimestamp(),
  });
  batch.set(rosterRef, {
    memberUids: memberUids.slice(0, 200),
    inviteIds: inviteIds.slice(-500),
    updatedAt: serverTimestamp(),
    updatedBy: user.uid,
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `invites/${inviteId}`);
  }

  const baseUrl = `${window.location.origin}${window.location.pathname}`;
  const link = `${baseUrl}?convite=${encodeURIComponent(inviteId)}`;
  return {
    invite: {
      id: inviteId,
      name: cleanName,
      email: cleanEmail,
      role,
      status: 'pending',
      createdBy: user.uid,
    },
    link,
  };
}

export async function listAdminData(): Promise<{
  members: MemberRecord[];
  invites: InviteRecord[];
}> {
  const user = auth.currentUser;
  if (!user) return { members: [], invites: [] };

  const rosterRef = doc(db, 'group_admin', 'roster');
  let memberUids: string[] = [user.uid];
  let inviteIds: string[] = [];

  try {
    const rosterSnap = await getDoc(rosterRef);
    if (rosterSnap.exists()) {
      const d = rosterSnap.data();
      memberUids = Array.isArray(d.memberUids) ? [...d.memberUids] : [user.uid];
      inviteIds = Array.isArray(d.inviteIds) ? [...d.inviteIds] : [];
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'group_admin/roster');
  }

  if (!memberUids.includes(user.uid)) memberUids.push(user.uid);

  const invites: InviteRecord[] = [];
  let rosterNeedsSync = false;

  await Promise.all(
    inviteIds.map(async (id) => {
      if (!ID_REGEX.test(id)) return;
      try {
        const snap = await getDoc(doc(db, 'invites', id));
        if (snap.exists()) {
          const inv = { id: snap.id, ...(snap.data() as Omit<InviteRecord, 'id'>) };
          invites.push(inv);
          if (inv.status === 'accepted' && inv.acceptedBy && !memberUids.includes(inv.acceptedBy)) {
            memberUids.push(inv.acceptedBy);
            rosterNeedsSync = true;
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `invites/${id}`);
      }
    }),
  );

  if (rosterNeedsSync) {
    try {
      await setDoc(rosterRef, {
        memberUids: memberUids.slice(0, 200),
        inviteIds: inviteIds.slice(-500),
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'group_admin/roster');
    }
  }

  const members: MemberRecord[] = [];
  await Promise.all(
    memberUids.map(async (uid) => {
      if (!ID_REGEX.test(uid)) return;
      try {
        const mSnap = await getDoc(doc(db, 'members', uid));
        if (!mSnap.exists()) return;
        const m = mSnap.data() as MemberRecord;
        let email = '';
        try {
          const pSnap = await getDoc(doc(db, 'members', uid, 'private', 'info'));
          if (pSnap.exists() && typeof pSnap.data().email === 'string') {
            email = pSnap.data().email;
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.GET, `members/${uid}/private/info`);
        }
        members.push({ ...m, email });
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `members/${uid}`);
      }
    }),
  );

  members.sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt-BR'));
  invites.sort((a, b) => {
    const order = { pending: 0, accepted: 1, revoked: 2 };
    return order[a.status] - order[b.status];
  });

  return { members, invites };
}

export async function revokeInvite(inviteId: string): Promise<void> {
  assertValidId(inviteId, 'convite');
  const path = `invites/${inviteId}`;
  try {
    await updateDoc(doc(db, 'invites', inviteId), { status: 'revoked' });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteInvite(inviteId: string): Promise<void> {
  assertValidId(inviteId, 'convite');
  const user = auth.currentUser;
  if (!user) throw new Error('Usuário não autenticado.');
  const batch = writeBatch(db);
  batch.delete(doc(db, 'invites', inviteId));
  batch.update(doc(db, 'group_admin', 'roster'), {
    inviteIds: arrayRemove(inviteId),
    updatedAt: serverTimestamp(),
    updatedBy: user.uid,
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `invites/${inviteId}`);
  }
}

export async function updateMember(
  uid: string,
  patch: { displayName?: string; role?: MemberRole; status?: MemberStatus },
): Promise<void> {
  assertValidId(uid, 'uid');
  const path = `members/${uid}`;
  const updatePayload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (patch.displayName !== undefined) {
    updatePayload.displayName = clampString(patch.displayName, 80, 'Usuário');
  }
  if (patch.role !== undefined) {
    updatePayload.role = patch.role === 'admin' ? 'admin' : 'operador';
  }
  if (patch.status !== undefined) {
    updatePayload.status = patch.status === 'disabled' ? 'disabled' : 'active';
  }
  try {
    await updateDoc(doc(db, 'members', uid), updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  if (auth.currentUser && uid === auth.currentUser.uid) {
    await refreshMembershipState(auth.currentUser);
  }
}

export async function removeMember(uid: string): Promise<void> {
  assertValidId(uid, 'uid');
  const user = auth.currentUser;
  if (!user) throw new Error('Usuário não autenticado.');
  if (uid === user.uid) throw new Error('Você não pode excluir o próprio usuário.');

  const batch = writeBatch(db);
  batch.delete(doc(db, 'members', uid, 'private', 'info'));
  batch.delete(doc(db, 'members', uid));
  batch.update(doc(db, 'group_admin', 'roster'), {
    memberUids: arrayRemove(uid),
    updatedAt: serverTimestamp(),
    updatedBy: user.uid,
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `members/${uid}`);
  }
}

function buildSettingsPayload(
  raw: Record<string, unknown>,
  ledgerKeys: string[],
  uid: string,
) {
  return {
    bankMap: (raw.bankMap && typeof raw.bankMap === 'object' ? raw.bankMap : {}) as Record<string, unknown>,
    saldoInicial: (raw.saldoInicial && typeof raw.saldoInicial === 'object' ? raw.saldoInicial : {}) as Record<string, unknown>,
    catMap: (raw.catMap && typeof raw.catMap === 'object' ? raw.catMap : {}) as Record<string, unknown>,
    wiped: Boolean(raw.wiped),
    ledgerKeys: ledgerKeys.slice(0, 2000),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
}

function extractCfgData(data: Record<string, unknown>) {
  return {
    bankMap: data.bankMap || {},
    saldoInicial: data.saldoInicial || {},
    catMap: data.catMap || {},
    wiped: Boolean(data.wiped),
  };
}

function extractLedgerData(data: Record<string, unknown>) {
  return {
    add: Array.isArray(data.add) ? data.add : [],
    edit: data.edit && typeof data.edit === 'object' ? data.edit : {},
    del: Array.isArray(data.del) ? data.del : [],
  };
}

function extractRemindersData(data: Record<string, unknown>) {
  return {
    v: typeof data.v === 'number' ? data.v : 7,
    tarefas: Array.isArray(data.tarefas) ? data.tarefas : [],
    feitos: data.feitos && typeof data.feitos === 'object' ? data.feitos : {},
  };
}

export function createDBC() {
  return {
    async get() {
      const docs: Array<{ id: string; data: () => Record<string, unknown> }> = [];
      let ledgerKeys: string[] = [];

      try {
        const cfgSnap = await getDoc(doc(db, 'group_settings', 'main'));
        if (cfgSnap.exists()) {
          const raw = cfgSnap.data() as Record<string, unknown>;
          ledgerKeys = Array.isArray(raw.ledgerKeys)
            ? raw.ledgerKeys.filter((k): k is string => typeof k === 'string' && ID_REGEX.test(k))
            : [];
          cachedLedgerKeys = [...ledgerKeys];
          const cfgOnly = extractCfgData(raw);
          docs.push({ id: 'cfg', data: () => cfgOnly });
        } else {
          cachedLedgerKeys = [];
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, 'group_settings/main');
      }

      try {
        const remSnap = await getDoc(doc(db, 'group_reminders', 'main'));
        if (remSnap.exists()) {
          const remData = extractRemindersData(remSnap.data() as Record<string, unknown>);
          docs.push({ id: 'lembretes', data: () => remData });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, 'group_reminders/main');
      }

      await Promise.all(
        ledgerKeys.map(async (ledgerId) => {
          try {
            const lSnap = await getDoc(doc(db, 'group_ledgers', ledgerId));
            if (lSnap.exists()) {
              const lData = extractLedgerData(lSnap.data() as Record<string, unknown>);
              docs.push({ id: ledgerId, data: () => lData });
            }
          } catch (err) {
            handleFirestoreError(err, OperationType.GET, `group_ledgers/${ledgerId}`);
          }
        }),
      );

      return { docs };
    },

    doc(docId: string) {
      return {
        async set(data: Record<string, unknown>) {
          const uid = auth.currentUser?.uid;
          if (!uid) throw new Error('Usuário não autenticado.');

          if (docId === 'cfg') {
            const path = 'group_settings/main';
            let keys = [...cachedLedgerKeys];
            try {
              const existingSnap = await getDoc(doc(db, 'group_settings', 'main'));
              if (existingSnap.exists()) {
                const rawExisting = existingSnap.data();
                if (Array.isArray(rawExisting.ledgerKeys)) {
                  keys = rawExisting.ledgerKeys.filter(
                    (k): k is string => typeof k === 'string' && ID_REGEX.test(k),
                  );
                }
              }
              cachedLedgerKeys = [...keys];
              await setDoc(doc(db, 'group_settings', 'main'), buildSettingsPayload(data, keys, uid));
            } catch (err) {
              handleFirestoreError(err, OperationType.WRITE, path);
            }
            return;
          }

          if (docId === 'lembretes') {
            const path = 'group_reminders/main';
            const payload = {
              v: typeof data.v === 'number' ? data.v : 7,
              tarefas: (Array.isArray(data.tarefas) ? data.tarefas : []).slice(0, 500),
              feitos: (data.feitos && typeof data.feitos === 'object' ? data.feitos : {}) as Record<string, unknown>,
              updatedAt: serverTimestamp(),
              updatedBy: uid,
            };
            try {
              await setDoc(doc(db, 'group_reminders', 'main'), payload);
            } catch (err) {
              handleFirestoreError(err, OperationType.WRITE, path);
            }
            return;
          }

          assertValidId(docId, 'ledger');
          const ledgerPath = `group_ledgers/${docId}`;
          const ledgerPayload = {
            add: (Array.isArray(data.add) ? data.add : []).slice(0, 5000),
            edit: (data.edit && typeof data.edit === 'object' ? data.edit : {}) as Record<string, unknown>,
            del: (Array.isArray(data.del) ? data.del.map(String) : []).slice(0, 5000),
            updatedAt: serverTimestamp(),
            updatedBy: uid,
          };

          try {
            const settingsSnap = await getDoc(doc(db, 'group_settings', 'main'));
            const batch = writeBatch(db);
            batch.set(doc(db, 'group_ledgers', docId), ledgerPayload);
            if (settingsSnap.exists()) {
              batch.update(doc(db, 'group_settings', 'main'), {
                ledgerKeys: arrayUnion(docId),
                updatedAt: serverTimestamp(),
                updatedBy: uid,
              });
            } else {
              batch.set(
                doc(db, 'group_settings', 'main'),
                buildSettingsPayload({}, [docId], uid),
              );
            }
            await batch.commit();
            if (!cachedLedgerKeys.includes(docId)) cachedLedgerKeys.push(docId);
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, ledgerPath);
          }
        },

        async delete() {
          const uid = auth.currentUser?.uid;
          if (!uid) throw new Error('Usuário não autenticado.');
          assertValidId(docId, 'ledger');
          const ledgerPath = `group_ledgers/${docId}`;
          try {
            const settingsSnap = await getDoc(doc(db, 'group_settings', 'main'));
            const batch = writeBatch(db);
            batch.delete(doc(db, 'group_ledgers', docId));
            if (settingsSnap.exists()) {
              batch.update(doc(db, 'group_settings', 'main'), {
                ledgerKeys: arrayRemove(docId),
                updatedAt: serverTimestamp(),
                updatedBy: uid,
              });
            }
            await batch.commit();
            cachedLedgerKeys = cachedLedgerKeys.filter((k) => k !== docId);
          } catch (err) {
            handleFirestoreError(err, OperationType.DELETE, ledgerPath);
          }
        },
      };
    },
  };
}

export interface SharedUpdateEvent {
  type: 'cfg' | 'lembretes' | 'ledger';
  id: string;
  exists: boolean;
  data: Record<string, unknown> | null;
}

export function subscribeShared(onUpdate: (ev: SharedUpdateEvent) => void): () => void {
  const ledgerUnsubs = new Map<string, Unsubscribe>();
  let unsubSettings: Unsubscribe | null = null;
  let unsubReminders: Unsubscribe | null = null;
  let disposed = false;

  const syncLedgerListeners = (keys: string[]) => {
    const wanted = new Set(keys.filter((k) => ID_REGEX.test(k)));
    for (const [k, unsub] of ledgerUnsubs.entries()) {
      if (!wanted.has(k)) {
        unsub();
        ledgerUnsubs.delete(k);
        onUpdate({ type: 'ledger', id: k, exists: false, data: null });
      }
    }
    for (const k of wanted) {
      if (ledgerUnsubs.has(k)) continue;
      const path = `group_ledgers/${k}`;
      let initial = true;
      const unsub = onSnapshot(
        doc(db, 'group_ledgers', k),
        (snap) => {
          if (disposed || snap.metadata.hasPendingWrites) return;
          if (initial) {
            initial = false;
            return;
          }
          onUpdate({
            type: 'ledger',
            id: k,
            exists: snap.exists(),
            data: snap.exists()
              ? extractLedgerData(snap.data() as Record<string, unknown>)
              : null,
          });
        },
        (err) => {
          handleFirestoreError(err, OperationType.GET, path);
        },
      );
      ledgerUnsubs.set(k, unsub);
    }
  };

  let initialCfg = true;
  unsubSettings = onSnapshot(
    doc(db, 'group_settings', 'main'),
    (snap) => {
      if (disposed) return;
      if (snap.exists()) {
        const raw = snap.data() as Record<string, unknown>;
        const keys = Array.isArray(raw.ledgerKeys)
          ? raw.ledgerKeys.filter((k): k is string => typeof k === 'string' && ID_REGEX.test(k))
          : [];
        cachedLedgerKeys = [...keys];
        syncLedgerListeners(keys);
        if (!snap.metadata.hasPendingWrites && !initialCfg) {
          onUpdate({
            type: 'cfg',
            id: 'cfg',
            exists: true,
            data: extractCfgData(raw),
          });
        }
      }
      initialCfg = false;
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, 'group_settings/main');
    },
  );

  let initialRem = true;
  unsubReminders = onSnapshot(
    doc(db, 'group_reminders', 'main'),
    (snap) => {
      if (disposed || snap.metadata.hasPendingWrites) return;
      if (initialRem) {
        initialRem = false;
        return;
      }
      onUpdate({
        type: 'lembretes',
        id: 'lembretes',
        exists: snap.exists(),
        data: snap.exists()
          ? extractRemindersData(snap.data() as Record<string, unknown>)
          : null,
      });
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, 'group_reminders/main');
    },
  );

  return () => {
    disposed = true;
    if (unsubSettings) unsubSettings();
    if (unsubReminders) unsubReminders();
    for (const unsub of ledgerUnsubs.values()) unsub();
    ledgerUnsubs.clear();
  };
}

export function onAuthChange(cb: (snap: AuthSnapshot) => void): () => void {
  authListeners.add(cb);
  cb(currentSnapshot);
  return () => {
    authListeners.delete(cb);
  };
}

export function getAuthSnapshot(): AuthSnapshot {
  return currentSnapshot;
}

export async function refreshAuth(): Promise<AuthSnapshot> {
  return refreshMembershipState(auth.currentUser);
}

declare global {
  interface Window {
    FG_CLOUD?: {
      onAuthChange: typeof onAuthChange;
      getAuthSnapshot: typeof getAuthSnapshot;
      refreshAuth: typeof refreshAuth;
      loginGoogle: typeof loginGoogle;
      loginEmail: typeof loginEmail;
      registerEmail: typeof registerEmail;
      resendVerification: typeof resendVerification;
      reloadUser: typeof reloadUser;
      resetPassword: typeof resetPassword;
      changePassword: typeof changePassword;
      logout: typeof logout;
      getInvite: typeof getInvite;
      acceptInvite: typeof acceptInvite;
      createInvite: typeof createInvite;
      listAdminData: typeof listAdminData;
      revokeInvite: typeof revokeInvite;
      deleteInvite: typeof deleteInvite;
      updateMember: typeof updateMember;
      removeMember: typeof removeMember;
      createDBC: typeof createDBC;
      subscribeShared: typeof subscribeShared;
    };
  }
}

window.FG_CLOUD = {
  onAuthChange,
  getAuthSnapshot,
  refreshAuth,
  loginGoogle,
  loginEmail,
  registerEmail,
  resendVerification,
  reloadUser,
  resetPassword,
  changePassword,
  logout,
  getInvite,
  acceptInvite,
  createInvite,
  listAdminData,
  revokeInvite,
  deleteInvite,
  updateMember,
  removeMember,
  createDBC,
  subscribeShared,
};
