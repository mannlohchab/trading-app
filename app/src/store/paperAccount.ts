import { create } from 'zustand';

// The paper account picked to trade on. Kept with the user it belongs to, so it never carries over to
// someone else signing in, and only while the app is open: a fresh start is back on Account 1.
type PaperAccountState = {
  picked: { userId: string; accountId: string } | null;
  pick: (userId: string, accountId: string) => void;
};

export const usePaperAccountChoice = create<PaperAccountState>(set => ({
  picked: null,
  pick: (userId, accountId) => set({ picked: { userId, accountId } }),
}));
