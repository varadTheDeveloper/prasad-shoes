// "Post Office Excel": the client sends ONE India Post sheet for the day with PREPAID and COD parcels together,
// but the app keeps the two lists apart. So this box asks whether to add the other type's orders to the file.
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import type { PaymentType } from '@shared/types';
import { Button } from '@/components/ui';
import { typeName } from '@/components/TypeChooser';
import { C, R } from '@/lib/theme';
import { t } from '@/lib/i18n';

export function PostExcelSheet({
  visible, type, picked, others, range, onBoth, onOnly, onCancel,
}: {
  visible: boolean;
  type: PaymentType; // the list on screen
  picked: number; // ticked orders in it
  others: number; // orders of the other type for the same dates
  range: string;
  onBoth: () => void;
  onOnly: () => void;
  onCancel: () => void;
}) {
  const other = typeName(type === 'COD' ? 'PREPAID' : 'COD');
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={st.backdrop} onPress={onCancel} />
      <View style={st.sheet}>
        <Text style={st.title}>{t('Add the {type} orders too?', { type: other })}</Text>
        <Text style={st.text}>
          {t('You ticked {n} {type} orders.', { n: picked, type: typeName(type) })}{' '}
          {t('There are also {n} {type} orders for the same dates ({range}).', { n: others, type: other, range })}
        </Text>
        <Button title={t('Both in one Excel ({n})', { n: picked + others })} onPress={onBoth} />
        <Button kind="secondary" title={t('Only {type} ({n})', { type: typeName(type), n: picked })} onPress={onOnly} style={{ marginTop: 10 }} />
        <Button kind="link" title={t('Cancel')} onPress={onCancel} style={{ marginTop: 4 }} />
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: C.backdrop },
  sheet: { position: 'absolute', left: 16, right: 16, top: '26%', maxWidth: 420, alignSelf: 'center', marginHorizontal: 'auto', backgroundColor: C.card, borderRadius: R.card, padding: 20 },
  title: { fontSize: 18, fontWeight: '700', color: C.text },
  text: { fontSize: 15, color: C.muted, marginTop: 6, marginBottom: 16, lineHeight: 21 },
});
