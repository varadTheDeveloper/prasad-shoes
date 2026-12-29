import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import { api, apiFile, ApiError } from '@/lib/api';
import { saveFile } from '@/lib/download';
import { printLabels } from '@/lib/print';
import { getPref, setPref } from '@/lib/storage';
import { OrdersTable } from '@/components/OrdersTable';
import { useIsAdmin, usePermission } from '@/lib/auth';
import { Banner, Button, Checkbox, Chip, Header, Input, Loading, Muted, useWide } from '@/components/ui';
import { DateField } from '@/components/DateField';
import { ExcelSheet } from '@/components/ExcelSheet';
import { PostExcelSheet } from '@/components/PostExcelSheet';
import { DiscardSheet, TypeChooser } from '@/components/TypeChooser';
import { payText, shiftISO, shortDateTime, todayISO } from '@/lib/format';
import { setSelection } from '@/lib/selection';
import { pagesFor } from '@shared/label';
import { C, R, TYPE_COLOR } from '@/lib/theme';
import type { Order, PaymentType } from '@shared/types';
import { t } from '@/lib/i18n';

type PrintFilter = 'no' | 'yes' | 'all';
const PAGE = 50; // orders loaded at a time; more load while scrolling

function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

/**
 * Screen 6 · Orders: Prepaid and COD orders in SEPARATE lists (client, 16 Nov 2026). The tab opens with only
 * the two big PREPAID / COD buttons (client, 17 Nov 2026); the chosen list has "‹ Back" to them (also Android
 * back / browser ←; asks first when orders are ticked). From – To dates, printed status, search, Select all,
 * Print / Word / email and Excel all work inside the chosen type. 50 at a time; Select all = every matching order.
 */
export default function Orders() {
  const params = useLocalSearchParams<{ preset?: string; type?: string; at?: string }>();
  const admin = useIsAdmin();
  const canPrint = usePermission('LABEL_PRINT');
  const canReprint = usePermission('LABEL_REPRINT');
  const showAmount = usePermission('ORDER_VIEW_AMOUNT');
  const wide = useWide();
  const today = todayISO();

  // Which list: null = the two big buttons; Home's "Print today's labels" opens a given one directly.
  const [chosen, setChosen] = useState<PaymentType | null>(null);
  const ordType: PaymentType = chosen ?? 'PREPAID'; // for the queries while the buttons show (they are not run then)
  const tc = TYPE_COLOR[ordType];
  const web = Platform.OS === 'web';
  const histKey = 'psOrdersType'; // our mark on the browser history entry of a list
  function pickType(x: PaymentType) {
    setChosen(x);
    // Website: one history entry for the list, so the browser's ← comes back to the two buttons.
    if (web) {
      const h = window.history.state ?? {};
      if (h[histKey]) window.history.replaceState({ ...h, [histKey]: x }, '');
      else window.history.pushState({ ...h, [histKey]: x }, '');
    }
  }

  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [printed, setPrinted] = useState<PrintFilter>('all');
  const [deleted, setDeleted] = useState(false);
  const [q, setQ] = useState('');
  const search = useDebounced(q.trim(), 400);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [allIds, setAllIds] = useState<number | null>(null); // how many "Select all" picked
  const [autoSelect, setAutoSelect] = useState(false);
  const [selecting, setSelecting] = useState(false);
  // Owner only: "Table" view for checking orders (remembered on this device).
  const [view, setView] = useState<'list' | 'table'>('list');
  const [exporting, setExporting] = useState('');
  useEffect(() => {
    if (admin) getPref('orders_view').then((v) => v === 'table' && setView('table'));
  }, [admin]);
  const pickView = (v: 'list' | 'table') => {
    setView(v);
    setPref('orders_view', v);
  };
  const table = admin && view === 'table';

  // Owner only: "Send to Owner" emails the same Word file to the owner's address (set on the server).
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);
  const [sendMsg, setSendMsg] = useState<{ kind: 'ok' | 'danger'; text: string; keep?: boolean } | null>(null); // keep: shown while orders are still ticked
  // One id per send: a double tap / retry after a lost answer never emails twice. New id when the selection changes.
  const sendId = useRef(Crypto.randomUUID());
  useEffect(() => {
    sendId.current = Crypto.randomUUID();
  }, [selected]);

  // Home buttons open this screen with a preset: today, not printed, all ticked.
  useEffect(() => {
    if (params.type === 'COD' || params.type === 'PREPAID') pickType(params.type);
    if (params.preset === 'unprinted') {
      setFrom(todayISO());
      setTo(todayISO());
      setPrinted('no');
      setDeleted(false);
      setQ('');
      setAutoSelect(true);
    }
  }, [params.preset, params.at]); // "at" changes on every tap, so a second tap resets the filters again

  const filterQs = new URLSearchParams({
    type: ordType,
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    printed: deleted ? 'all' : printed,
    ...(deleted ? { deleted: '1' } : {}),
    ...(search ? { q: search } : {}),
  }).toString();

  const list = useInfiniteQuery({
    queryKey: ['orders', 'list', filterQs],
    queryFn: ({ pageParam }) =>
      api<{ orders: Order[]; total: number; counts?: Record<PaymentType, number> }>('GET', `/orders?${filterQs}&limit=${PAGE}&page=${pageParam}`),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (all.length * PAGE < last.total ? all.length + 1 : undefined),
    enabled: !!chosen,
  });
  const orders = list.data?.pages.flatMap((p) => p.orders) ?? [];
  const total = list.data?.pages[0]?.total ?? 0;
  const selectable = (o: Order) => !o.deleted_at && (!o.is_printed || canReprint);

  const olderQs = new URLSearchParams({ type: ordType, to: shiftISO(today, -1), printed: 'no', limit: '1' }).toString();
  const showOlder = from === today && to === today && printed !== 'yes' && !deleted && !search;
  const older = useQuery({
    queryKey: ['orders', 'older-unprinted', olderQs],
    queryFn: () => api<{ orders: Order[]; total: number }>('GET', `/orders?${olderQs}`),
    enabled: showOlder && !!chosen,
  });
  const olderCount = showOlder ? (older.data?.total ?? 0) : 0;

  // New filter = new list: clear the ticks.
  useEffect(() => {
    setSelected(new Set());
    setAllIds(null);
  }, [filterQs]);

  /** Tick every order that matches the filters (all pages), not just the ones on screen. */
  async function selectAll() {
    setSelecting(true);
    try {
      const r = await api<{ ids: number[] }>('GET', `/orders/ids?${filterQs}`);
      setSelected(new Set(r.ids));
      setAllIds(r.ids.length);
    } finally {
      setSelecting(false);
    }
  }
  useEffect(() => {
    if (autoSelect && list.data) {
      setAutoSelect(false);
      selectAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSelect, list.data]);

  const allSelected = allIds !== null && selected.size === allIds && allIds > 0;
  const toggleAll = () => (allSelected ? (setSelected(new Set()), setAllIds(null)) : selectAll());
  const toggle = (id: number) => {
    setAllIds(null);
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  };

  // Back (header button, Android back, browser ←): to the two buttons; ticked orders ask first.
  const selectedRef = useRef(0);
  selectedRef.current = selected.size;
  const [askClear, setAskClear] = useState(false);
  const leavingRef = useRef(false);
  function leave() {
    setAskClear(false);
    setSelected(new Set());
    setAllIds(null);
    setSendMsg(null);
    setExporting('');
    setChosen(null);
  }
  /** Leave the list; on the website through its history entry, so ← / → stay in step. */
  function leaveNow() {
    if (web && window.history.state?.[histKey]) {
      leavingRef.current = true;
      window.history.back(); // the popstate below calls leave()
    } else leave();
  }
  function goBack() {
    if (selectedRef.current > 0) setAskClear(true);
    else leaveNow();
  }
  const goBackRef = useRef(goBack);
  goBackRef.current = goBack;
  useEffect(() => {
    if (!chosen || !web) return;
    const onPop = () => {
      // Back from an order page to this list lands on the list's own entry: nothing to do.
      if (window.history.state?.[histKey]) return;
      if (leavingRef.current || selectedRef.current === 0) {
        leavingRef.current = false;
        leave();
      } else {
        // Browser ← with ticked orders: stay on the list and ask.
        window.history.pushState({ ...(window.history.state ?? {}), [histKey]: chosen }, '');
        setAskClear(true);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen]);
  // Android back: only while this screen is in front (an open order page handles its own back).
  useFocusEffect(
    useCallback(() => {
      if (!chosen || web) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        goBackRef.current();
        return true; // handled: stay in the app
      });
      return () => sub.remove();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chosen]),
  );
  // Opening the Orders tab from the bottom bar always starts at the two buttons.
  const navigation = useNavigation();
  useEffect(() => {
    const unsub = navigation.addListener('tabPress' as any, () => {
      if (!navigation.isFocused()) leave();
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation]);

  // Numbers on the two buttons: orders of each type not printed yet (all dates).
  const notPrinted = useQuery({
    queryKey: ['stats', 'orders-chooser'],
    queryFn: async () => {
      const [p, c] = await Promise.all([
        api<{ notPrinted: number }>('GET', '/stats?type=PREPAID'),
        api<{ notPrinted: number }>('GET', '/stats?type=COD'),
      ]);
      return { PREPAID: p.notPrinted, COD: c.notPrinted } as Record<PaymentType, number>;
    },
    enabled: !chosen,
    staleTime: 0, // fresh numbers every time the buttons show again
  });
  const chooserNotes = notPrinted.data
    ? (Object.fromEntries(
        (['PREPAID', 'COD'] as PaymentType[]).map((x) => [x, notPrinted.data[x] ? t('{n} not printed', { n: notPrinted.data[x] }) : t('All printed')]),
      ) as Record<PaymentType, string>)
    : { PREPAID: '', COD: '' };

  // Owner: "⬇ Excel" opens a box: Download, with a tick to also email the same file (remembered on this device).
  const [excelOpen, setExcelOpen] = useState(false);
  const [alsoEmail, setAlsoEmail] = useState(false);
  useEffect(() => {
    getPref('excel_email').then((v) => v === '1' && setAlsoEmail(true));
  }, []);
  const toggleEmail = () =>
    setAlsoEmail((v) => {
      setPref('excel_email', v ? '0' : '1');
      return !v;
    });
  const dmy = (iso: string) => iso.split('-').reverse().join('-');
  const excelRange = from || to ? `${from ? dmy(from) : t('start')} – ${to ? dmy(to) : t('today')}` : '';

  async function exportExcel() {
    setExcelOpen(false);
    setExporting('busy');
    const email = alsoEmail;
    let msg = '';
    try {
      const f = await apiFile('GET', `/orders/export?${filterQs}`);
      await saveFile(f.name, f.bytes);
      msg = t('Downloaded {name} – opens in Excel', { name: f.name });
    } catch (e) {
      msg = t((e as ApiError).message);
    }
    if (email) {
      try {
        await api('POST', `/orders/export/email?${filterQs}`, { client_request_id: Crypto.randomUUID() }, 120_000);
        msg += ' · ' + t('Sent to email ✓');
      } catch (e) {
        msg += ' · ' + t('Email failed: {m}', { m: t((e as ApiError).message) });
      }
    }
    setExporting(msg);
  }

  function download() {
    // Newest first, like the list
    const ids = [...selected].sort((a, b) => b - a);
    setSelection(ids);
    router.push({ pathname: '/labels', params: { n: String(ids.length) } });
  }

  // Owner only: "Print" – the print window of this browser / phone; the orders are marked printed.
  const [printing, setPrinting] = useState(false);
  async function print() {
    if (printing || selected.size === 0) return;
    setPrinting(true);
    setSendMsg(null);
    try {
      const ids = [...selected].sort((a, b) => b - a); // same order as Download Word
      const r = await printLabels(ids);
      setSendMsg({ kind: 'ok', text: t('{n} orders sent to the print window and marked printed.', { n: r.orders }) });
      setSelected(new Set());
      setAllIds(null);
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['stats'] });
      qc.invalidateQueries({ queryKey: ['batches'] });
    } catch (e) {
      setSendMsg({ kind: 'danger', text: t((e as Error).message) });
    } finally {
      setPrinting(false);
    }
  }

  // Owner only: "Post Office Excel" – the India Post booking sheet for the ticked orders (same order as the Word
  // labels). The ticks stay, so Word / Print can follow. Barcodes are typed in the Excel afterwards.
  // His sheet has both types together: when the other type has orders for the same dates, a box asks to add them.
  const [posting, setPosting] = useState(false);
  const [postOthers, setPostOthers] = useState<number[] | null>(null);
  async function askPostExcel() {
    if (posting || selected.size === 0) return;
    setPosting(true);
    setSendMsg(null);
    let others: number[] = [];
    try {
      const qs = new URLSearchParams({
        type: ordType === 'COD' ? 'PREPAID' : 'COD',
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        printed,
      }).toString();
      others = (await api<{ ids: number[] }>('GET', `/orders/ids?${qs}`)).ids;
    } catch (e) {
      setPosting(false);
      return setSendMsg({ kind: 'danger', text: t((e as Error).message) });
    }
    setPosting(false);
    if (others.length) setPostOthers(others);
    else postExcel([]);
  }
  async function postExcel(others: number[]) {
    setPostOthers(null);
    setPosting(true);
    try {
      const ids = [...[...selected].sort((a, b) => b - a), ...others]; // ticked first, then the other type (newest first)
      const f = await apiFile('POST', '/labels/post-excel', { orderIds: ids });
      await saveFile(f.name, f.bytes);
      setSendMsg({
        kind: 'ok',
        keep: true,
        text:
          t('Downloaded {name} – {n} parcels. Now type the barcode numbers in it.', { name: f.name, n: ids.length }) +
          (f.noWeight ? ' ' + t('Weight is empty for {n}: type those too.', { n: f.noWeight }) : ''),
      });
    } catch (e) {
      setSendMsg({ kind: 'danger', text: t((e as Error).message) });
    } finally {
      setPosting(false);
    }
  }

  async function sendToOwner() {
    if (sending || selected.size === 0) return;
    setSending(true);
    setSendMsg(null);
    try {
      const ids = [...selected].sort((a, b) => b - a); // same order as Download Word
      // Up to 2 minutes: a big Word file + the email provider can be slow. A retry with the same id never sends twice.
      const r = await api<{ to: string; orders: number }>('POST', '/labels/email', { orderIds: ids, client_request_id: sendId.current }, 120_000);
      setSendMsg({ kind: 'ok', text: t('Orders successfully sent to {to}', { to: r.to }) });
      setSelected(new Set()); // cleared only after the email was accepted
      setAllIds(null);
      qc.invalidateQueries({ queryKey: ['batches'] });
    } catch (e) {
      const ae = e as ApiError;
      // Clear reasons are shown as they are; anything else gets the plain retry message. Selection is kept.
      const keep = ['BUSY', 'RATE_LIMITED', 'EMAIL_NOT_SET_UP', 'FORBIDDEN', 'VALIDATION'];
      setSendMsg({ kind: 'danger', text: keep.includes(ae.code) ? t(ae.message) : t('Unable to send email. Please try again.') });
    } finally {
      setSending(false);
    }
  }

  const postButton = (
    <Button
      kind="secondary"
      title={posting ? t('Preparing…') : t('⬇ Post Office Excel')}
      onPress={askPostExcel}
      loading={posting}
      disabled={posting || sending || printing}
      style={{ paddingHorizontal: 16 }}
    />
  );

  const statusChips = !deleted ? (
    <View style={st.chips}>
      {/* Tap again to show both (no separate "All") */}
      <Chip title={t('Not printed')} active={printed === 'no'} onPress={() => setPrinted(printed === 'no' ? 'all' : 'no')} />
      <Chip title={t('Printed')} active={printed === 'yes'} onPress={() => setPrinted(printed === 'yes' ? 'all' : 'yes')} />
    </View>
  ) : null;

  const filters = (
    <View style={[st.filters, { maxWidth: wide ? 1100 : 720 }]}>
      {deleted ? (
        <Pressable onPress={() => setDeleted(false)} style={st.deletedBar} hitSlop={6}>
          <Text style={{ color: C.danger, fontSize: 14, fontWeight: '700' }}>{t('Showing deleted orders · tap to go back')}</Text>
        </Pressable>
      ) : null}
      <View style={st.card}>
        <View style={[st.line, !wide && { flexWrap: 'wrap' }]}>
          <View style={{ flexDirection: 'row', gap: 10, flex: wide ? 1.2 : undefined, width: wide ? undefined : '100%' }}>
            <DateField label={t('From')} value={from} onChange={setFrom} max={to || undefined} />
            <DateField label={t('To')} value={to} onChange={setTo} min={from || undefined} />
          </View>
          <View style={[st.searchBox, wide ? { flex: 1, marginTop: 18 } : { width: '100%' }]}>
            <Text style={st.searchIcon}>🔍</Text>
            <Input value={q} onChangeText={setQ} placeholder={t('Search name, mobile or pincode')} style={st.searchInput} />
          </View>
        </View>
        <View style={[st.line, { marginTop: 10, justifyContent: 'space-between' }]}>
          {statusChips ?? <View />}
          {table && total > 0 ? (
            <Button
              kind="secondary"
              title={exporting === 'busy' ? t('Preparing…') : `⬇ Excel (${total})`}
              loading={exporting === 'busy'}
              onPress={() => setExcelOpen(true)}
              style={{ paddingVertical: 8, paddingHorizontal: 14 }}
            />
          ) : null}
        </View>
        {exporting && exporting !== 'busy' ? <Muted style={{ marginTop: 8 }}>{exporting}</Muted> : null}
        <ExcelSheet
          visible={excelOpen}
          count={total}
          range={excelRange}
          alsoEmail={alsoEmail}
          onToggleEmail={toggleEmail}
          onCancel={() => setExcelOpen(false)}
          onDownload={exportExcel}
        />
      </View>
      {olderCount > 0 ? (
        <Pressable
          onPress={() => {
            setFrom('');
            setTo(shiftISO(today, -1));
            setPrinted('no');
          }}
          style={st.older}
          hitSlop={6}
        >
          <Text style={{ color: C.action, fontSize: 14, fontWeight: '600' }}>
            {t(olderCount === 1 ? '⚠ {n} older order not printed – show it' : '⚠ {n} older orders not printed – show them', { n: olderCount })}
          </Text>
        </Pressable>
      ) : null}
      {!table && total > 0 ? (
        <View style={st.bar}>
          {canPrint && !deleted ? (
            <Pressable style={st.selectAll} onPress={toggleAll} disabled={selecting} hitSlop={6}>
              {selecting ? <ActivityIndicator color={C.action} /> : <Checkbox checked={allSelected} onPress={toggleAll} />}
              <Text style={{ fontSize: 15, color: C.text, fontWeight: '600' }}>{t('Select all ({n})', { n: total })}</Text>
            </Pressable>
          ) : (
            <View />
          )}
          <Muted style={{ fontSize: 13 }}>
            {t('{a} of {b}', { a: orders.length, b: total })}
          </Muted>
        </View>
      ) : null}
      {allSelected && allIds! < total ? (
        <Muted style={{ fontSize: 13, marginBottom: 6 }}>
          {t(
            total - allIds! === 1 ? '{n} printed order skipped – only the owner can print again' : '{n} printed orders skipped – only the owner can print again',
            { n: total - allIds! },
          )}
        </Muted>
      ) : null}
    </View>
  );

  const renderItem = ({ item: o, index }: { item: Order; index: number }) => {
    const sel = selected.has(o.id);
    const meta = [o.pincode, o.size ? t('{n} no', { n: o.size }) : '', o.product_name ?? '', o.note ?? ''].filter(Boolean).join(' · ');
    const pay = payText(o, showAmount);
    return (
      <View style={[st.rowWrap, { maxWidth: wide ? 1100 : 720 }]}>
        <Pressable
          onPress={() => router.push(`/order/${o.id}`)}
          style={({ pressed }) => [st.row, index === 0 && st.first, index === orders.length - 1 && st.last, sel && { backgroundColor: tc.tint }, pressed && { backgroundColor: C.pressed }]}
        >
          {canPrint && !deleted ? (
            <View style={{ opacity: selectable(o) ? 1 : 0.35 }}>
              <Checkbox checked={sel} onPress={selectable(o) ? () => toggle(o.id) : undefined} />
            </View>
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={st.line}>
              <View style={[st.dot, { backgroundColor: o.deleted_at ? C.danger : o.is_printed ? C.ok : C.warn }]} />
              <Text style={st.name} numberOfLines={1}>
                {o.ship_name}
              </Text>
              {o.dup_override ? <Text style={st.flag}>{t('Saved anyway')}</Text> : null}
              {pay ? <Text style={st.amount}>{pay}</Text> : null}
              <Text style={[st.status, { color: o.deleted_at ? C.danger : o.is_printed ? C.ok : C.warn }]}>
                {o.deleted_at ? t('Deleted') : o.is_printed ? t('Printed') : t('Not printed')}
              </Text>
            </View>
            <Text style={st.meta} numberOfLines={1}>
              {shortDateTime(o.created_at)} · {o.created_by_name}
              {meta ? ` · ${meta}` : ''}
              {wide ? ` · ${o.mobile1}` : ''}
            </Text>
          </View>
        </Pressable>
      </View>
    );
  };


  if (!chosen) {
    return (
      <View style={{ flex: 1, backgroundColor: C.ground }}>
        <Header title={t('Orders')} />
        <View style={st.chooser}>
          <Muted style={{ marginBottom: 14 }}>{t('Pick which orders to see')}</Muted>
          <TypeChooser onPick={pickType} notes={chooserNotes} />
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: C.ground }}>
      <DiscardSheet
        visible={askClear}
        title={t('Clear the selection?')}
        text={t('{n} ticked orders will be unticked.', { n: selected.size })}
        discardLabel={t('Untick all')}
        keepLabel={t('Keep')}
        onDiscard={leaveNow}
        onKeep={() => setAskClear(false)}
      />
      <PostExcelSheet
        visible={!!postOthers}
        type={ordType}
        picked={selected.size}
        others={postOthers?.length ?? 0}
        range={from && from === to ? dmy(from) : excelRange || t('Any date')}
        onBoth={() => postExcel(postOthers ?? [])}
        onOnly={() => postExcel([])}
        onCancel={() => setPostOthers(null)}
      />
      <Header
        // Phone + owner: List / Table share the top bar, so the short word fits ("COD orders" was cut to "COD or…").
        title={admin && !wide ? chosen : chosen === 'COD' ? t('COD orders') : t('PREPAID orders')}
        titleColor={tc.main}
        onBack={goBack}
        right={
          admin ? (
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Chip title={t('List')} active={!table} onPress={() => pickView('list')} />
              <Chip title={t('Table')} active={table} onPress={() => pickView('table')} />
            </View>
          ) : undefined
        }
      />
      {table ? (
        <View style={{ flex: 1 }}>
          <View style={{ paddingHorizontal: 18, paddingTop: 14 }}>{filters}</View>
          <OrdersTable
            orders={orders}
            total={total}
            loading={list.isLoading}
            loadingMore={list.isFetchingNextPage}
            onEnd={() => list.hasNextPage && !list.isFetchingNextPage && list.fetchNextPage()}
            onRefresh={() => list.refetch()}
            refreshing={list.isRefetching}
          />
        </View>
      ) : (
      <FlatList
        data={orders}
        keyExtractor={(o) => String(o.id)}
        renderItem={renderItem}
        ListHeaderComponent={filters}
        ListEmptyComponent={list.isLoading ? <Loading /> : <Muted style={{ textAlign: 'center', padding: 30 }}>{t('No orders for this filter.')}</Muted>}
        onEndReached={() => list.hasNextPage && !list.isFetchingNextPage && list.fetchNextPage()}
        onEndReachedThreshold={0.5}
        ListFooterComponent={
          total > 0 ? (
            <View style={{ padding: 16, alignItems: 'center', gap: 10 }}>
              {list.isFetchingNextPage ? <ActivityIndicator color={C.action} /> : null}
              <Muted>
                {t('Showing {a} of {b}', { a: orders.length, b: total })}
              </Muted>
              {admin && !deleted ? <Button kind="link" title={t('Show deleted orders')} onPress={() => setDeleted(true)} /> : null}
            </View>
          ) : admin && !deleted ? (
            <Button kind="link" title={t('Show deleted orders')} onPress={() => setDeleted(true)} />
          ) : undefined
        }
        contentContainerStyle={{ padding: 18, paddingBottom: 24 }}
        keyboardShouldPersistTaps="handled"
        onRefresh={() => list.refetch()}
        refreshing={list.isRefetching}
      />
      )}
      {sendMsg && !table && (selected.size === 0 || sendMsg.kind === 'danger' || sendMsg.keep) ? (
        <View style={[st.footer, { paddingBottom: selected.size > 0 && canPrint ? 0 : 12 }]}>
          <View style={{ width: '100%', maxWidth: wide ? 1100 : 720, alignSelf: 'center' }}>
            <Pressable onPress={() => setSendMsg(null)}>
              <Banner kind={sendMsg.kind} text={sendMsg.text} />
            </Pressable>
          </View>
        </View>
      ) : null}
      {canPrint && selected.size > 0 && !table ? (
        <View style={st.footer}>
          {/* Phone + owner (3 buttons): count on top, the three buttons side by side below.
              Otherwise one row: count left, button(s) right. The count never shrinks. */}
          <View style={[st.footerCard, { maxWidth: wide ? 1100 : 720 }, admin && !wide && st.footerStacked]}>
            <View style={admin && !wide ? st.footerCountRow : st.footerCount}>
              <Text style={{ fontSize: 17, fontWeight: '700', color: C.text }} numberOfLines={1}>
                {t('{n} selected', { n: selected.size })}
              </Text>
              <Muted>
                {admin && !wide ? '· ' : ''}
                {t(pagesFor(selected.size) === 1 ? '{n} A4 page' : '{n} A4 pages', { n: pagesFor(selected.size) })}
              </Muted>
            </View>
            {admin && !wide ? postButton : null}
            <View style={[st.footerButtons, admin && !wide && { justifyContent: 'space-between', gap: 8 }]}>
              {admin && wide ? postButton : null}
              {admin ? (
                <Button
                  kind="secondary"
                  title={sending ? t('Sending…') : wide ? t('✉  Send to Owner') : t('✉ Email')}
                  onPress={sendToOwner}
                  loading={sending}
                  disabled={sending || printing || selected.size === 0}
                  style={wide ? { paddingHorizontal: 16 } : { flex: 1, paddingHorizontal: 6 }}
                />
              ) : null}
              {admin ? (
                <Button
                  kind="secondary"
                  title={printing ? t('Preparing…') : t('🖨  Print')}
                  onPress={print}
                  loading={printing}
                  disabled={sending || printing || selected.size === 0}
                  style={wide ? { paddingHorizontal: 16 } : { flex: 1, paddingHorizontal: 6 }}
                />
              ) : null}
              <Button
                title={admin && !wide ? t('⬇ Word') : t('Download Word')}
                onPress={download}
                disabled={sending || printing}
                style={admin && !wide ? { flex: 1, paddingHorizontal: 6 } : { paddingHorizontal: 22 }}
              />
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  chooser: { width: '100%', maxWidth: 560, alignSelf: 'center', padding: 18, paddingTop: 22 },
  filters: { width: '100%', alignSelf: 'center', marginBottom: 4 },
  card: { backgroundColor: C.card, borderWidth: 1, borderColor: C.border, borderRadius: R.card, padding: 12, marginBottom: 10 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  searchBox: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  searchIcon: { position: 'absolute', left: 12, zIndex: 1, fontSize: 15 },
  searchInput: { flex: 1, paddingLeft: 38 },
  deletedBar: { backgroundColor: C.dangerTint, borderRadius: R.card, padding: 10, marginBottom: 10 },
  older: { paddingVertical: 4, marginBottom: 8 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, paddingVertical: 6, marginBottom: 4 },
  selectAll: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowWrap: { width: '100%', alignSelf: 'center' },
  row: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.border,
    borderTopWidth: 0,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
  },
  first: { borderTopWidth: 1, borderTopLeftRadius: R.card, borderTopRightRadius: R.card },
  last: { borderBottomLeftRadius: R.card, borderBottomRightRadius: R.card },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { fontSize: 16, fontWeight: '700', color: C.text, flex: 1 },
  amount: { fontSize: 14, fontWeight: '700', color: C.text },
  status: { fontSize: 12, fontWeight: '700' },
  flag: { fontSize: 11, fontWeight: '700', color: C.danger },
  meta: { fontSize: 13, color: C.muted, marginTop: 3, marginLeft: 16 },
  footer: { padding: 12, backgroundColor: C.ground },
  footerButtons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10 },
  footerCount: { flexShrink: 0, marginRight: 10 },
  footerCountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  footerStacked: { flexDirection: 'column', alignItems: 'stretch', gap: 10 },
  footerCard: {
    width: '100%',
    alignSelf: 'center',
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: R.card,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
