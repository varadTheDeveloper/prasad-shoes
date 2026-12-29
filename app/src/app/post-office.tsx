import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import * as Crypto from 'expo-crypto';
import { api, apiFile, ApiError } from '@/lib/api';
import { getPostSelection } from '@/lib/selection';
import { saveFile } from '@/lib/download';
import { Banner, Button, Card, Input, Loading, Muted, Page, useWide } from '@/components/ui';
import { TypeBadge } from '@/components/TypeChooser';
import { dayTime } from '@/lib/format';
import { cleanBarcode, cleanGrams, type PostItem, type PostList } from '@shared/barcode';
import { C, R } from '@/lib/theme';
import { t } from '@/lib/i18n';

interface Draft {
  barcode: string;
  grams: string;
  saved: string; // "barcode|grams" as last saved
  error?: { barcode?: string; grams?: string };
}
const keyOf = (barcode: string, grams: string) => `${barcode.trim()}|${grams.trim()}`;
const toDraft = (i: PostItem): Draft => {
  const barcode = i.barcode ?? '';
  const grams = i.grams === null ? '' : String(i.grams);
  return { barcode, grams, saved: keyOf(barcode, grams) };
};

/**
 * Post Office Excel (owner; client, 29 Dec 2026): the ticked parcels, COD first. He types or scans the India Post
 * barcode and the weight of each one; every box is saved with the order when he leaves it, so he can stop and go on
 * later. Then: Download Excel, Email to owner, Send to Post Office (only when every parcel is complete).
 */
export default function PostOffice() {
  const wide = useWide(700);
  const [ids] = useState(getPostSelection);
  const [list, setList] = useState<PostList | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState<'' | 'excel' | 'owner' | 'post'>('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'danger'; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);

  // Always the newest text, also inside a save that started earlier.
  const live = useRef<Record<number, Draft>>({});
  const put = (id: number, d: Partial<Draft>) => {
    live.current = { ...live.current, [id]: { ...live.current[id], ...d } };
    setDrafts(live.current);
  };
  const boxes = useRef<Record<string, ComponentRef<typeof TextInput> | null>>({});
  // One id per finished sheet: a retry after a lost answer never emails twice. New one when something changes.
  const sendId = useRef(Crypto.randomUUID());

  async function load() {
    setLoadError('');
    try {
      const l = await api<PostList>('POST', '/post/list', { orderIds: ids });
      live.current = Object.fromEntries(l.items.map((i) => [i.id, toDraft(i)]));
      setDrafts(live.current);
      setList(l);
    } catch (e) {
      setLoadError((e as ApiError).message);
    }
  }
  useEffect(() => {
    if (ids.length) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Saves one parcel's two boxes. true = saved (or nothing to save). One save at a time per parcel. */
  const saving = useRef<Record<number, Promise<boolean>>>({});
  function save(id: number): Promise<boolean> {
    const run = async () => {
      const d = live.current[id];
      if (!d) return true;
      if (keyOf(d.barcode, d.grams) === d.saved && !d.error) return true;
      const barcode = d.barcode.trim() ? cleanBarcode(d.barcode) : null;
      const grams = d.grams.trim() ? cleanGrams(d.grams) : null;
      const error = {
        ...(d.barcode.trim() && !barcode ? { barcode: t('Barcode must be like EY585201264IN') } : {}),
        ...(d.grams.trim() && grams === null ? { grams: t('Grams, e.g. 800') } : {}),
      };
      if (error.barcode || error.grams) {
        put(id, { error });
        return false;
      }
      try {
        const r = await api<{ barcode: string | null; grams: number | null }>('PUT', '/post/item', { id, barcode, grams });
        const now = live.current[id];
        // Typed more while saving? Keep that text; it is saved when he leaves the box.
        const b = now.barcode === d.barcode ? (r.barcode ?? '') : now.barcode;
        put(id, { barcode: b, saved: keyOf(r.barcode ?? '', r.grams === null ? '' : String(r.grams)), error: undefined });
        sendId.current = Crypto.randomUUID();
        return true;
      } catch (e) {
        const ae = e as ApiError;
        put(id, { error: { barcode: ae.fields?.barcode ?? ae.message } });
        return false;
      }
    };
    const p = (saving.current[id] ?? Promise.resolve(true)).then(run, run);
    saving.current[id] = p;
    return p;
  }

  const items = list?.items ?? [];
  const ready = (id: number) => {
    const d = drafts[id];
    return !!d && !d.error && !!cleanBarcode(d.barcode) && cleanGrams(d.grams) !== null;
  };
  const done = items.filter((i) => ready(i.id)).length;
  const left = items.length - done;

  /** Enter (a USB scanner presses it by itself): to the same box of the next parcel, skipping filled ones. */
  function next(index: number, box: 'barcode' | 'grams') {
    const n = items.slice(index + 1).find((i) => !live.current[i.id][box].trim());
    if (n) boxes.current[`${box}${n.id}`]?.focus();
    else boxes.current[`${box}${items[index].id}`]?.blur();
  }

  /** Every box saved first, so the file always has what is on the screen. */
  async function saveAll(): Promise<boolean> {
    const ok = await Promise.all(items.map((i) => save(i.id)));
    const bad = ok.filter((x) => !x).length;
    if (bad) setMsg({ kind: 'danger', text: t('{n} parcels need a correction – see the red boxes.', { n: bad }) });
    return !bad;
  }
  async function act(what: 'excel' | 'owner' | 'post') {
    if (busy) return;
    setConfirm(false);
    setBusy(what);
    setMsg(null);
    try {
      if (!(await saveAll())) return;
      if (what === 'excel') {
        const f = await apiFile('POST', '/post/excel', { orderIds: ids });
        await saveFile(f.name, f.bytes);
        setMsg({ kind: 'ok', text: t('Downloaded {name}', { name: f.name }) });
      } else {
        const r = await api<{ to: string; orders: number }>('POST', '/post/email', { orderIds: ids, to: what, client_request_id: sendId.current }, 120_000);
        sendId.current = Crypto.randomUUID();
        setMsg({ kind: 'ok', text: t('Sent {n} parcels to {to}', { n: r.orders, to: r.to }) });
        if (what === 'post') setList((l) => l && { ...l, sentAt: new Date().toISOString(), sentCount: l.items.length });
      }
    } catch (e) {
      setMsg({ kind: 'danger', text: (e as ApiError).message });
    } finally {
      setBusy('');
    }
  }
  async function askPost() {
    if (busy) return;
    setMsg(null);
    setBusy('post');
    const ok = await saveAll();
    setBusy('');
    if (ok) setConfirm(true);
  }

  const back = () => (router.canGoBack() ? router.back() : router.replace('/orders'));
  const cod = items.filter((i) => i.payment_type === 'COD').length;

  return (
    <Page title={t('Post Office Excel')}>
      <Pressable onPress={back} style={{ marginBottom: 10 }}>
        <Text style={{ color: C.action, fontSize: 15, fontWeight: '600' }}>{t('‹ Back to orders')}</Text>
      </Pressable>
      {!ids.length ? (
        <Banner kind="info" text={t('No orders selected. Go to Orders, tick the orders and tap Post Office Excel.')} />
      ) : loadError ? (
        <>
          <Banner kind="danger" text={loadError} />
          <Button title={t('Try again')} onPress={load} />
        </>
      ) : !list ? (
        <Loading />
      ) : (
        <>
          <View style={[st.top, !left && { backgroundColor: C.okTint }]}>
            <Text style={{ fontSize: 18, fontWeight: '700', color: left ? C.action : C.ok }}>
              {left ? t('{a} of {b} parcels ready', { a: done, b: items.length }) : t('All {n} parcels ready ✓', { n: items.length })}
            </Text>
            <Text style={{ color: left ? C.action : C.ok }}>{`COD ${cod} · PREPAID ${items.length - cod}`}</Text>
          </View>
          <Muted style={{ marginBottom: 12 }}>
            {t('Scan or type the barcode. Only the 9 digits are enough: 585201264 becomes EY585201264IN. Everything is saved by itself.')}
          </Muted>
          {list.sentAt ? (
            <Banner kind="warn" text={t('{n} of these parcels were already sent to the post office: {time}', { n: list.sentCount, time: dayTime(list.sentAt) })} />
          ) : null}
          {items.map((o, i) => {
            const d = drafts[o.id];
            return (
              <Card key={o.id} style={[st.row, wide && st.rowWide, ready(o.id) && { borderColor: C.ok }]}>
                <View style={{ flexDirection: 'row', gap: 10, flex: wide ? 1 : undefined, alignItems: 'center', minWidth: 0 }}>
                  <Text style={[st.no, ready(o.id) && { color: C.ok }]}>{ready(o.id) ? '✓' : i + 1}</Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 16, fontWeight: '700', color: C.text }} numberOfLines={1}>
                      {o.ship_name}
                    </Text>
                    <Muted style={{ fontSize: 13 }}>{[o.city, o.pincode, o.amount !== null ? `₹${o.amount.toLocaleString('en-IN')}` : ''].filter(Boolean).join(' · ')}</Muted>
                  </View>
                  <TypeBadge type={o.payment_type} />
                </View>
                <View style={{ flexDirection: 'row', gap: 10, width: wide ? 370 : '100%' }}>
                  <View style={{ flex: 1 }}>
                    <Input
                      ref={(el: ComponentRef<typeof TextInput> | null) => {
                        boxes.current[`barcode${o.id}`] = el;
                      }}
                      value={d.barcode}
                      onChangeText={(v) => put(o.id, { barcode: v, error: undefined })}
                      onBlur={() => save(o.id)}
                      onSubmitEditing={() => next(i, 'barcode')}
                      submitBehavior="submit"
                      returnKeyType="next"
                      placeholder={t('Barcode')}
                      accessibilityLabel={`${t('Barcode')} ${o.ship_name}`}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      autoComplete="off"
                      maxLength={20}
                      error={!!d.error?.barcode}
                    />
                  </View>
                  <View style={{ width: 116 }}>
                    <Input
                      ref={(el: ComponentRef<typeof TextInput> | null) => {
                        boxes.current[`grams${o.id}`] = el;
                      }}
                      value={d.grams}
                      onChangeText={(v) => put(o.id, { grams: v, error: undefined })}
                      onBlur={() => save(o.id)}
                      onSubmitEditing={() => next(i, 'grams')}
                      submitBehavior="submit"
                      returnKeyType="next"
                      keyboardType="number-pad"
                      placeholder={t('Grams')}
                      accessibilityLabel={`${t('Grams')} ${o.ship_name}`}
                      autoComplete="off"
                      maxLength={5}
                      error={!!d.error?.grams}
                    />
                  </View>
                </View>
                {d.error ? <Text style={st.error}>{[d.error.barcode, d.error.grams].filter(Boolean).join(' · ')}</Text> : null}
              </Card>
            );
          })}
          {msg ? <Banner kind={msg.kind} text={msg.text} /> : null}
          <View style={{ gap: 10, marginTop: 6 }}>
            <Button title={busy === 'excel' ? t('Preparing…') : t('⬇ Download Excel')} onPress={() => act('excel')} loading={busy === 'excel'} disabled={!!busy} />
            <Button
              kind="secondary"
              title={busy === 'owner' ? t('Sending…') : t('✉ Email to owner')}
              onPress={() => act('owner')}
              loading={busy === 'owner'}
              disabled={!!busy || !list.ownerEmail}
            />
            <Button
              kind="secondary"
              title={busy === 'post' ? t('Sending…') : t('✉ Send to Post Office')}
              onPress={askPost}
              loading={busy === 'post'}
              disabled={!!busy || !list.postEmail || left > 0}
            />
            {!list.postEmail ? (
              <Muted style={{ textAlign: 'center' }}>{t('The post office email is not set up on the server yet.')}</Muted>
            ) : left ? (
              <Muted style={{ textAlign: 'center' }}>{t('Send to Post Office opens when every barcode and weight is filled ({n} left).', { n: left })}</Muted>
            ) : null}
          </View>
          <Modal visible={confirm} transparent animationType="fade" onRequestClose={() => setConfirm(false)}>
            <Pressable style={{ flex: 1, backgroundColor: C.backdrop }} onPress={() => setConfirm(false)} />
            <View style={st.sheet}>
              <Text style={{ fontSize: 18, fontWeight: '700', color: C.text }}>{t('Send {n} parcels to the post office?', { n: items.length })}</Text>
              <Text style={st.sheetText}>
                {t('To')}: {list.postEmail}
                {'\n'}
                {`COD ${cod} · PREPAID ${items.length - cod}`}
              </Text>
              {list.sentAt ? (
                <Banner kind="warn" text={t('{n} of these parcels were already sent to the post office: {time}', { n: list.sentCount, time: dayTime(list.sentAt) })} />
              ) : null}
              <Button title={list.sentAt ? t('Send again') : t('Send')} onPress={() => act('post')} />
              <Button kind="link" title={t('Cancel')} onPress={() => setConfirm(false)} style={{ marginTop: 4 }} />
            </View>
          </Modal>
        </>
      )}
    </Page>
  );
}

const st = StyleSheet.create({
  top: { backgroundColor: C.tint, borderRadius: R.card, padding: 16, flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', marginBottom: 10 },
  row: { padding: 12, gap: 10, marginBottom: 8 },
  rowWide: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  no: { width: 26, fontSize: 15, fontWeight: '700', color: C.muted, textAlign: 'center' },
  error: { color: C.danger, fontSize: 13, width: '100%' },
  sheet: { position: 'absolute', left: 16, right: 16, top: '26%', maxWidth: 420, alignSelf: 'center', marginHorizontal: 'auto', backgroundColor: C.card, borderRadius: R.card, padding: 20 },
  sheetText: { fontSize: 15, color: C.muted, marginTop: 6, marginBottom: 16, lineHeight: 22 },
});
