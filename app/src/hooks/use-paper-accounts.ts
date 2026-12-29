import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';

import { fetchAccounts, startingAccount } from '@/lib/paperTrading';
import { useAuth } from '@/store/auth';
import { usePaperAccountChoice } from '@/store/paperAccount';

/** The user's paper accounts and the one being traded on: the one they picked, else Account 1. */
export function usePaperAccounts() {
  const userId = useAuth(s => s.user?.id);
  const picked = usePaperAccountChoice(s => s.picked);
  const pick = usePaperAccountChoice(s => s.pick);
  const query = useQuery({ queryKey: ['paper-accounts', userId], enabled: Boolean(userId), queryFn: () => fetchAccounts(userId!) });
  const accounts = query.data ?? [];
  // A picked account stays picked even if it disappears from the list: the server then refuses its
  // orders, which is right. Falling back to another account here would trade on it unasked.
  const mine = picked && picked.userId === userId ? picked.accountId : null;
  const accountId = mine ?? startingAccount(accounts);
  // The starting account counts as picked too, so pausing it elsewhere cannot move the user to another one.
  useEffect(() => { if (userId && !mine && accountId) pick(userId, accountId); }, [userId, mine, accountId, pick]);
  return {
    userId, accounts, accountId, query,
    account: accounts.find(a => a.id === accountId) ?? null,
    select: (id: string) => { if (userId) pick(userId, id); },
  };
}
