import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { Text } from '@/components/ui/AppText';
import { usePaperAccounts } from '@/hooks/use-paper-accounts';
import { makeStyles, usePalette } from '@/hooks/use-theme';
import { formatUsd } from '@/lib/format';

/** Which paper account to trade on. The choice is shared: the ticket, chart marks and Profile follow it. */
export function PaperAccountSelect({ disabled, onChange }: { disabled?: boolean; onChange?: () => void }) {
  const styles = useStyles();
  const Palette = usePalette();
  const { accounts, account, accountId, select, query } = usePaperAccounts();
  const [open, setOpen] = useState(false);
  const name = account?.name ?? (query.isError ? 'Account unavailable' : accounts.length ? 'Choose an account' : 'Loading account…');
  return <View style={styles.box}>
    <Pressable accessibilityRole="button" accessibilityLabel={`Trading account: ${name}`} accessibilityState={{ expanded: open, disabled: Boolean(disabled) }}
      disabled={disabled || !accounts.length} onPress={() => { if (!open) void query.refetch(); setOpen(!open); }} style={styles.row}>
      <Text style={styles.name} numberOfLines={1}>{name}</Text>
      <SymbolView name={{ ios: open ? 'chevron.up' : 'chevron.down', android: open ? 'expand_less' : 'expand_more', web: open ? 'expand_less' : 'expand_more' }} size={18} tintColor={Palette.textSecondary} accessible={false} />
    </Pressable>
    {open && !disabled && accounts.map(a => <Pressable key={a.id} accessibilityRole="radio" accessibilityState={{ selected: a.id === accountId }}
      onPress={() => { setOpen(false); if (a.id !== accountId) { select(a.id); onChange?.(); } }} style={[styles.row, styles.option, a.id === accountId && styles.selected]}>
      <Text style={styles.name} numberOfLines={1}>{a.name}</Text>
      <Text style={styles.meta}>{a.status === 'ACTIVE' ? formatUsd(a.available) : 'Paused'}</Text>
    </Pressable>)}
  </View>;
}
const useStyles = makeStyles((Palette) => ({
  box: { borderWidth: 1, borderColor: Palette.border, borderRadius: 12, backgroundColor: Palette.bg, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 48, paddingHorizontal: 14 },
  option: { borderTopWidth: 1, borderTopColor: Palette.border }, selected: { backgroundColor: Palette.cardHover },
  name: { color: Palette.text, fontWeight: '600', flexShrink: 1 }, meta: { color: Palette.textSecondary },
}));
