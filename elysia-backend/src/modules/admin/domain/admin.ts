// What an administrator may do to an account. Pure functions: no framework, database or I/O.
import type { AccountStatus } from '../../identity/domain/account';

export const ROLES = ['USER', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export type Target = { id: string; status: AccountStatus; role: Role; phoneVerified: boolean; phoneWaived: boolean };
export type UserChange = { status?: 'ACTIVE' | 'SUSPENDED'; role?: Role };
export type Decision =
  | { ok: true; set: { status?: AccountStatus; role?: Role; waivePhone?: true } }
  | { ok: false; error: 'SELF_CHANGE' | 'ACCOUNT_DELETED' };

/**
 * Administrators can't suspend or demote themselves (that is how a panel loses its last one), and a
 * deleted account stays as it is. Activating a pending account waives phone verification; lifting a
 * suspension returns the account to where it was before.
 */
export function decideUserChange(actorId: string, target: Target, change: UserChange): Decision {
  if (target.status === 'DELETED') return { ok: false, error: 'ACCOUNT_DELETED' };
  const set: { status?: AccountStatus; role?: Role; waivePhone?: true } = {};
  if (change.role && change.role !== target.role) set.role = change.role;
  if (change.status === 'SUSPENDED' && target.status !== 'SUSPENDED') set.status = 'SUSPENDED';
  if (change.status === 'ACTIVE' && target.status === 'SUSPENDED') {
    set.status = target.phoneVerified || target.phoneWaived ? 'ACTIVE' : 'PENDING_PHONE_VERIFICATION';
  }
  if (change.status === 'ACTIVE' && target.status === 'PENDING_PHONE_VERIFICATION') {
    set.status = 'ACTIVE';
    if (!target.phoneVerified) set.waivePhone = true;
  }
  if (target.id === actorId && (set.role || set.status === 'SUSPENDED')) return { ok: false, error: 'SELF_CHANGE' };
  return { ok: true, set };
}
