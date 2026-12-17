import { useMemo, useState } from "react";
import {
  fmtM,
  buildOrderGroups,
  parseDate,
  distributeClientCredits,
  buildReturnCredits,
  sameClient,
  getMonth,
  monthTitle,
  orderEffectiveTotal,
  discountFactor,
} from "../utils/index.js";
import { dateTimeKey, fmtDateTime } from "../utils/ledger.js";
import {
  KPI,
  TableWrap,
  TR,
  TD,
  TH,
  MoneyCell,
  ProductThumb,
} from "../components/UI.jsx";
import { OrderCard } from "../components/OrderCard.jsx";
import { S } from "../utils/styles.js";
import {
  Btn,
  IconBtn,
  Modal,
  Field,
  TextInput,
  DateField,
  SelectField,
  Toolbar,
  todayString,
} from "../components/Form.jsx";
import OpeningBalanceModal from "../components/OpeningBalanceModal.jsx";
import CreateOrderModal from "../components/CreateOrderModal.jsx";
import OrderDetailModal from "../components/OrderDetailModal.jsx";
import StatementModal from "../components/StatementModal.jsx";
import { useData, AFFECTS } from "../store/DataContext.jsx";
import { useUI } from "../store/UIContext.jsx";
import {
  apiPost,
  deleteOffset,
  deleteReturn,
  deleteOpeningBalance,
  deletePayment,
  saveOffset,
  savePayment,
  updateOffset,
  updatePayment,
} from "../services/api.js";

const norm = (s) =>
  String(s || "")
    .trim()
    .toLowerCase();

function LedgerEntry({ entry, onEdit, onDelete }) {
  const meta = {
    opening: {
      icon: "📌",
      color: "#d29922",
      bg: "rgba(210,153,34,0.10)",
      title: "Начальный остаток долга",
    },

    payment: {
      icon: "💵",
      color: "var(--green)",
      bg: "rgba(63,185,80,0.08)",
      title: "Оплата",
    },

    offset: {
      icon: "🔁",
      color: "#a371f7",
      bg: "rgba(163,113,247,0.08)",
      title: "Взаимозачёт",
    },
  }[entry.kind];

  const displayAmount = Math.abs(entry.amount);

  const sign = entry.kind === "opening" ? "" : "−";

  return (
    <div
      style={{
        background: meta.bg,
        border: `1px solid ${meta.color}33`,
        borderLeft: `4px solid ${meta.color}`,
        borderRadius: 14,
        padding: "14px 16px",
        marginBottom: 10,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 10,
        }}
      >
        <div
          style={{
            fontWeight: 700,
            color: meta.color,
            fontSize: 14,
          }}
        >
          {meta.icon} {meta.title}
          {entry.kind === "offset" && entry.supplier && (
            <span
              style={{
                fontWeight: 500,
                color: "var(--text)",
              }}
            >
              {" "}
              → {entry.supplier}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span
            style={{
              fontFamily: "JetBrains Mono, monospace",
              fontWeight: 700,
              fontSize: 15,
              color: meta.color,
              whiteSpace: "nowrap",
            }}
          >
            {sign}
            {fmtM(displayAmount)}
          </span>
          {onEdit && (
            <IconBtn title="Изменить" onClick={() => onEdit(entry)}>
              ✏️
            </IconBtn>
          )}
          {onDelete && (
            <IconBtn
              title="Удалить"
              color="var(--red)"
              onClick={() => onDelete(entry)}
            >
              🗑
            </IconBtn>
          )}
        </div>
      </div>

      {entry.kind === "offset" && (
        <div
          style={{
            fontSize: 12.5,
            color: "var(--muted)",
            marginTop: 4,
          }}
        >
          клиент заплатил напрямую поставщику, деньги к нам не поступали
        </div>
      )}

      {entry.kind === "opening" && (
        <div
          style={{
            fontSize: 12.5,
            color: "var(--muted)",
            marginTop: 4,
          }}
        >
          Долг, существовавший до начала учёта в приложении
          {entry.openingRemaining !== undefined && (
            <span
              style={{
                marginLeft: 8,
                fontWeight: 700,
                color: entry.openingRemaining > 0 ? "#d29922" : "var(--green)",
              }}
            >
              {entry.openingRemaining > 0
                ? `· осталось погасить: ${fmtM(entry.openingRemaining)}`
                : "· погашен"}
            </span>
          )}
        </div>
      )}

      {entry.comment && (
        <div
          style={{
            fontSize: 12.5,
            color: "var(--muted)",
            marginTop: 4,
          }}
        >
          💬 {entry.comment}
        </div>
      )}

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          marginTop: 8,
          fontSize: 11.5,
          color: "var(--muted)",
        }}
      >
        <span>📅 {fmtDateTime(entry.date)}</span>

        <span
          style={{
            fontFamily: "JetBrains Mono, monospace",
          }}
        >
          остаток: {fmtM(entry.balanceAfter)}
        </span>
      </div>
    </div>
  );
}

export default function ClientDetailPage({
  client,
  orders,
  payments,
  returns,
  offsets,
  openingBalances,
  debtRow,
  isMobile,
  onBack,
}) {
  const clientKey = norm(client);

  const arr = (x) => (Array.isArray(x) ? x : []);

  const { data: store, mutate } = useData();
  const { toast, confirm } = useUI();

  const [modal, setModal] = useState(null); // 'payment' | 'offset' | 'opening'
  const [form, setForm] = useState({});
  const [saving, setSaving] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [statementOpen, setStatementOpen] = useState(false);
  const [openOrder, setOpenOrder] = useState(null);
  const [expandedMonths, setExpandedMonths] = useState({});

  // ── ПЕРЕОЦЕНКА ОСТАТКА ───────────────────────────────────────────────
  // Цена упала, а у клиента ещё лежит товар по старой цене: долг уменьшается
  // на кол-во × (старая − новая). Касса и зарплата не затрагиваются.
  const emptyRpItem = { product: "", quantity: "", oldPrice: "", newPrice: "" };
  const [rp, setRp] = useState(null); // {date, items:[...]}
  // Индивидуальные цены клиента (вместо каталожных)
  const [cp, setCp] = useState(null); // {product, price}

  // Удалить клиента целиком: заказы, оплаты, возвраты, зачёты, нач. остаток.
  const removeClientAll = () =>
    confirm({
      title: `Удалить клиента «${client}» полностью?`,
      text: "Будут удалены ВСЕ его заказы, оплаты, возвраты, взаимозачёты и начальный остаток. Финансы и долги пересчитаются без него. Это нельзя отменить.",
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(
            () => apiPost({ action: "deleteClientAll", name: client }),
            [
              ...new Set([
                ...AFFECTS.order,
                ...AFFECTS.payment,
                ...AFFECTS.return,
                ...AFFECTS.offset,
                ...AFFECTS.opening,
                ...AFFECTS.client,
              ]),
            ],
          );
          toast("Клиент удалён", "ok");
          onBack?.();
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  const clientRow = arr(store.clients).find((c) => norm(c.name) === clientKey);
  const clientMarket = clientRow?.market || "";
  const suppliersList = arr(store.suppliers);

  // Те же отметки "не хватает"/"не поместилось", что и на странице
  // Заказы — иначе итоги по заказу тут и там расходятся.
  const stockOutMap = useMemo(() => {
    const m = new Map();
    arr(store.stockOuts).forEach((r) => {
      if (r.orderId && r.product && Number(r.qty) > 0)
        m.set(`${r.orderId}::${r.product}`, Number(r.qty));
    });
    return m;
  }, [store.stockOuts]);
  const notFitMap = useMemo(() => {
    const m = new Map();
    arr(store.notFits).forEach((r) => {
      if (r.orderId && r.product && Number(r.qty) > 0)
        m.set(`${r.orderId}::${r.product}`, Number(r.qty));
    });
    return m;
  }, [store.notFits]);

  const openModal = (kind) => {
    if (kind === "payment") setForm({ date: todayString(), amount: "" });
    if (kind === "offset")
      setForm({ date: todayString(), supplier: "", amount: "", comment: "" });
    setModal(kind);
  };

  const handleEditEntry = (entry) => {
    if (entry.kind === "payment") {
      setForm({
        id: entry.id,
        date: String(entry.date || "").split(" ")[0],
        amount: String(Math.abs(entry.amount)),
      });
      setModal("payment");
    } else if (entry.kind === "offset") {
      setForm({
        id: entry.id,
        date: String(entry.date || "").split(" ")[0],
        supplier: entry.supplier,
        amount: String(Math.abs(entry.amount)),
        comment: entry.comment || "",
      });
      setModal("offset");
    } else if (entry.kind === "opening") {
      setForm({
        entry: {
          id: entry.id,
          name: client,
          amount: Math.abs(entry.amount),
          date: entry.date,
          comment: entry.comment,
        },
      });
      setModal("opening");
    }
  };

  const handleDeleteEntry = (entry) =>
    confirm({
      title: "Удалить запись?",
      text:
        entry.kind === "offset"
          ? "Взаимозачёт удалится целиком — и у клиента, и у поставщика."
          : "Действие нельзя отменить.",
      danger: true,
      onConfirm: async () => {
        try {
          if (entry.kind === "payment")
            await mutate(() => deletePayment(entry.id), AFFECTS.payment);
          else if (entry.kind === "offset")
            await mutate(() => deleteOffset(entry.id), AFFECTS.offset);
          else if (entry.kind === "opening")
            await mutate(() => deleteOpeningBalance(entry.id), AFFECTS.opening);
          toast("Удалено", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  const saveModal = async () => {
    try {
      setSaving(true);
      if (modal === "payment") {
        const amount = Number(form.amount);
        if (!amount || amount <= 0) return toast("Укажите сумму", "err");
        await mutate(
          () =>
            form.id
              ? updatePayment({
                  paymentId: form.id,
                  amount,
                  paymentDate: form.date,
                })
              : savePayment({
                  client,
                  market: clientMarket,
                  amount,
                  paymentDate: form.date,
                }),
          AFFECTS.payment,
        );
      } else if (modal === "offset") {
        const amount = Number(form.amount);
        if (!form.id && !form.supplier)
          return toast("Выберите поставщика", "err");
        if (!amount || amount <= 0) return toast("Укажите сумму", "err");
        await mutate(
          () =>
            form.id
              ? updateOffset({
                  id: form.id,
                  amount,
                  date: form.date,
                  comment: form.comment,
                })
              : saveOffset({
                  client,
                  supplier: form.supplier,
                  amount,
                  date: form.date,
                  comment: form.comment,
                  market: clientMarket,
                }),
          AFFECTS.offset,
        );
      }
      toast("Сохранено", "ok");
      setModal(null);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  // =========================
  // ЗАКАЗЫ КЛИЕНТА
  // =========================

  const clientOrders = useMemo(
    () => arr(orders).filter((o) => sameClient(o.client, client)),
    [orders, client],
  );

  // =========================
  // ВСЕ ПЛАТЕЖИ КЛИЕНТА
  // =========================

  const allClientPayments = useMemo(
    () => arr(payments).filter((p) => sameClient(p.client, client)),
    [payments, client],
  );

  // =========================
  // ПРЯМЫЕ ОПЛАТЫ
  // =========================
  //
  // При взаимозачёте backend создаёт
  // служебную запись с:
  //
  // OFFSET:OFS_XXXXXXXX
  //
  // Её здесь НЕ считаем как обычную оплату.
  //

  const directPayments = useMemo(
    () =>
      allClientPayments.filter(
        (p) =>
          !String(p.orderId || "")
            .trim()
            .startsWith("OFFSET:"),
      ),
    [allClientPayments],
  );

  // =========================
  // ВОЗВРАТЫ
  // =========================

  const clientReturns = useMemo(
    () => arr(returns).filter((r) => sameClient(r.client, client)),
    [returns, client],
  );

  // =========================
  // ВЗАИМОЗАЧЁТЫ
  // =========================

  const clientOffsets = useMemo(
    () => arr(offsets).filter((o) => sameClient(o.client, client)),
    [offsets, client],
  );

  // =========================
  // НАЧАЛЬНЫЕ ОСТАТКИ
  // =========================

  const clientOpening = useMemo(
    () =>
      arr(openingBalances).filter(
        (o) => o.type === "client" && sameClient(o.name, client),
      ),
    [openingBalances, client],
  );

  // =========================
  // ГРУППЫ ЗАКАЗОВ
  // =========================

  // Единая "водопадная" разноска: непривязанные оплаты и взаимозачёты
  // гасят СНАЧАЛА начальный остаток (самый старый долг), а уже потом —
  // заказы от старого к новому. Используем ту же функцию, что и
  // страница "Заказы", чтобы статус оплаты конкретного заказа совпадал
  // везде, даже если оплата была внесена через карточку клиента/
  // должника без привязки к заказу.
  const { groups, openingRemaining } = useMemo(() => {
    const baseGroups = buildOrderGroups(clientOrders);

    // На карточке клиента все входящие записи (заказы, оплаты, зачёты,
    // нач. остаток) уже отобраны через sameClient — они точно относятся
    // к этому клиенту, даже если где-то сохранены под другим вариантом
    // имени (напр. "Элдияр" вместо "Элдияр ДФ"). Но distributeClientCredits
    // группирует по точному имени (без учёта алиасов), поэтому
    // "выравниваем" имя во всех записях на каноничное — иначе, например,
    // нач. остаток, сохранённый под другим вариантом имени, не свяжется
    // с заказами клиента внутри самой функции.
    const normGroups = baseGroups.map((g) => ({ ...g, client }));
    const normPayments = directPayments.map((p) => ({ ...p, client }));
    const normOffsets = clientOffsets.map((o) => ({ ...o, client }));
    const normOpening = clientOpening.map((o) => ({ ...o, name: client }));

    const { groups: withCredits, openingRemainingByClient } =
      distributeClientCredits(
        normGroups,
        normPayments,
        normOffsets,
        normOpening,
        buildReturnCredits(normGroups, clientReturns),
        clientReturns.map((r) => ({ ...r, client })),
        { stockOutMap, notFitMap },
      );

    // Для отображения новые заказы сверху
    const sorted = [...withCredits].sort(
      (a, b) => parseDate(b.orderDate) - parseDate(a.orderDate),
    );

    return {
      groups: sorted,
      openingRemaining: openingRemainingByClient[clientKey] || 0,
    };
  }, [
    clientOrders,
    directPayments,
    clientOffsets,
    clientOpening,
    clientReturns,
    client,
    clientKey,
  ]);
  // =========================
  // ИТОГИ
  // =========================

  const grossSum = groups.reduce((s, g) => s + Number(g.totalSum || 0), 0);

  const retSum = clientReturns.reduce((s, r) => s + Number(r.amount || 0), 0);
  // переоценки цен (REP_) хранятся вместе с возвратами и так же уменьшают долг,
  // но показываем их отдельно от настоящих возвратов
  const isRepRow = (r) => String(r.id || "").startsWith("REP_");
  const realReturns = clientReturns.filter((r) => !isRepRow(r));
  const repRows = clientReturns.filter(isRepRow);
  const retRealSum = realReturns.reduce((s, r) => s + Number(r.amount || 0), 0);
  const repSum = repRows.reduce((s, r) => s + Number(r.amount || 0), 0);
  const removeRep = (r) =>
    confirm({
      title: "Удалить переоценку?",
      text: `${String(r.product || "").replace("Переоценка: ", "")}, ${r.quantity} шт, −${fmtM(r.amount)}. Долг клиента вернётся на эту сумму.`,
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(() => deleteReturn(r.id), AFFECTS.return);
          toast("Переоценка удалена", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  const paidSum = directPayments.reduce((s, p) => s + Number(p.amount || 0), 0);

  const offsetSum = clientOffsets.reduce(
    (s, o) => s + Number(o.amount || 0),
    0,
  );

  const openingSum = clientOpening.reduce(
    (s, o) => s + Number(o.amount || 0),
    0,
  );

  // =========================
  // ТЕКУЩИЙ ДОЛГ
  // =========================
  //
  // ВАЖНО:
  //
  // Не берём debtRow.debt как единственный
  // источник истины.
  //
  // Считаем непосредственно из данных,
  // включая взаимозачёты.
  //

  // Скидка 3% (Кубаныч ДФ, Элдияр ДФ) — клиент платит 97% суммы заказа.
  const discountSum = groups.reduce(
    (s, g) =>
      s +
      orderEffectiveTotal(g, stockOutMap, notFitMap) *
        (1 - discountFactor(g.client, g.deliveryDate || g.orderDate)),
    0,
  );

  // Недоставленное (не хватило / не поместилось) — не считаем: заказано
  // и долг только по тому, что реально отправили.
  const undeliveredSum = groups.reduce(
    (s, g) =>
      s +
      Math.max(
        0,
        Number(g.totalSum || 0) -
          Number(g.returnedAmount || 0) -
          orderEffectiveTotal(g, stockOutMap, notFitMap),
      ),
    0,
  );
  const totalSum = grossSum - undeliveredSum;

  const calculatedDebt =
    totalSum - retSum - paidSum - offsetSum + openingSum - discountSum;

  const debt = Math.max(0, calculatedDebt);
  // Переплата: клиент заплатил больше, чем должен — это уже НАШ долг ему
  const weOwe = Math.max(0, -calculatedDebt);

  // =========================
  // ЕДИНАЯ ЛЕНТА
  // =========================

  const feed = useMemo(() => {
    const events = [
      // Заказы
      ...groups.map((g) => ({
        kind: "order",
        date: g.orderDate,
        amount: Number(g.totalSum || 0),
      })),

      // Начальный остаток
      ...clientOpening.map((o, idx) => ({
        kind: "opening",
        date: o.date,
        amount: Number(o.amount || 0),
        id: o.id,
        comment: o.comment,
        // Показываем остаток общей суммы нач. остатка только на последней
        // по счёту записи, чтобы не дублировать одно и то же число,
        // если у клиента несколько записей нач. остатка.
        openingRemaining:
          idx === clientOpening.length - 1 ? openingRemaining : undefined,
      })),

      // Прямые оплаты
      ...directPayments.map((p) => ({
        kind: "payment",
        date: p.paymentDate,
        amount: -Number(p.amount || 0),
        id: p.id,
      })),

      // Взаимозачёты
      ...clientOffsets.map((o) => ({
        kind: "offset",
        date: o.date,
        amount: -Number(o.amount || 0),
        id: o.id,
        supplier: o.supplier,
        comment: o.comment,
      })),

      // Возвраты
      ...clientReturns.map((r) => ({
        kind: "return",
        date: r.date,
        amount: -Number(r.amount || 0),
        id: r.id,
      })),
    ].sort((a, b) => dateTimeKey(a.date) - dateTimeKey(b.date));

    let running = 0;

    // Рассчитываем накопленный остаток (balanceAfter) в хронологическом порядке
    events.forEach((e) => {
      running += e.amount;
      e.balanceAfter = running;
    });

    return events
      .filter(
        (e) =>
          e.kind === "opening" || e.kind === "payment" || e.kind === "offset",
      )
      .sort((a, b) => {
        // 1. Если один из элементов — opening, поднимаем его наверх
        if (a.kind === "opening" && b.kind !== "opening") return -1;
        if (b.kind === "opening" && a.kind !== "opening") return 1;

        // 2. Все остальные элементы (payment, offset) сортируем от новых к старым
        return dateTimeKey(b.date) - dateTimeKey(a.date);
      });
  }, [
    groups,
    clientOpening,
    openingRemaining,
    directPayments,
    clientOffsets,
    clientReturns,
  ]);
  const kpiGrid = isMobile ? S.kpiGridMobile : S.kpiGrid;

  // Заказы по календарным месяцам ДОСТАВКИ: сколько заказов и на какую сумму
  // («К оплате» — как в карточке) за каждый месяц.
  const monthSections = useMemo(() => {
    const map = new Map();
    groups.forEach((g) => {
      const key = getMonth(g.deliveryDate || g.orderDate) || "—";
      if (!map.has(key)) map.set(key, { key, groups: [], sum: 0, debt: 0 });
      const m = map.get(key);
      const eff = orderEffectiveTotal(g, stockOutMap, notFitMap);
      const paid =
        g.totalPaidAmount !== undefined
          ? Number(g.totalPaidAmount || 0)
          : Number(g.paidAmount || 0) + Number(g.offsetAmount || 0);
      m.groups.push(g);
      m.groups.sort(
        (a, b) =>
          parseDate(b.deliveryDate || b.orderDate) -
          parseDate(a.deliveryDate || a.orderDate),
      );
      const f = discountFactor(g.client, g.deliveryDate || g.orderDate);
      m.sum += eff * f;
      m.debt += Math.max(0, eff - Math.min(eff, paid)) * f;
    });
    return [...map.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
  }, [groups, stockOutMap, notFitMap, clientReturns]);

  // Долг только по заказам — после всех оплат, без начального остатка
  // Берём из общего долга (минус то, что осталось по нач. остатку): так
  // «Долг по заказам» и «Текущий долг» всегда согласованы. Раньше сумма по
  // заказам по отдельности не учитывала переплату одного заказа
  // (например, после возврата/недоставки) в счёт других.
  const ordersDebt = Math.max(0, debt - (openingRemaining || 0));

  // товары клиента из его заказов + последняя цена
  const rpProducts = useMemo(() => {
    const m = {};
    clientOrders.forEach((r) => {
      const k = String(r.product || "").trim();
      if (k) m[k] = Number(r.price || 0) || m[k] || 0;
    });
    return m;
  }, [clientOrders]);
  const catalog = arr(store.prices);
  const myPrices = catalog
    .map((p) => {
      const cps = p.clientPrices || {};
      const key = Object.keys(cps).find((n) => norm(n) === norm(client));
      return key
        ? {
            product: p.product,
            price: Number(cps[key]),
            base: Number(p.price || 0),
          }
        : null;
    })
    .filter(Boolean);
  const saveCp = async (product, price) => {
    if (!product) return toast("Выберите товар", "err");
    const n = Number(String(price || "").replace(",", "."));
    if (price !== 0 && !(n > 0)) return toast("Укажите цену", "err");
    try {
      setSaving(true);
      await mutate(
        () =>
          apiPost({
            action: "saveClientPrice",
            client,
            product,
            price: price === 0 ? 0 : n,
          }),
        AFFECTS.price,
      );
      toast(price === 0 ? "Цена клиента убрана" : "Цена сохранена", "ok");
      if (price !== 0) setCp({ product: "", price: "" });
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };
  const rpNames = Object.keys(rpProducts).sort((a, b) =>
    a.localeCompare(b, "ru"),
  );
  const setRpItem = (i, patch) =>
    setRp((f) => {
      const items = f.items.map((it, j) =>
        j === i ? { ...it, ...patch } : it,
      );
      if (patch.product && i === items.length - 1)
        items.push({ ...emptyRpItem });
      return { ...f, items };
    });
  const rpNum = (x) => Number(String(x || "").replace(",", "."));
  const rpSum = (it) => {
    const q = rpNum(it.quantity);
    const d = rpNum(it.oldPrice) - rpNum(it.newPrice);
    return q > 0 && d > 0 ? q * d : 0;
  };
  const rpTotal = rp ? rp.items.reduce((s, it) => s + rpSum(it), 0) : 0;
  const saveRp = async () => {
    const list = rp.items.filter((it) => it.product);
    if (!list.length) return toast("Выберите товар", "err");
    for (const it of list) {
      if (!(rpNum(it.quantity) > 0))
        return toast(`Укажите количество: ${it.product}`, "err");
      if (!(rpNum(it.oldPrice) > 0) || !(rpNum(it.newPrice) >= 0))
        return toast(`Укажите старую и новую цену: ${it.product}`, "err");
      if (!(rpNum(it.oldPrice) > rpNum(it.newPrice)))
        return toast(
          `${it.product}: новая цена должна быть ниже старой`,
          "err",
        );
    }
    try {
      setSaving(true);
      let done = 0;
      let failed = null;
      await mutate(async () => {
        for (const it of list) {
          try {
            await apiPost({
              action: "saveRepricing",
              client,
              market: clientMarket,
              date: rp.date || todayString(),
              product: it.product,
              quantity: rpNum(it.quantity),
              oldPrice: rpNum(it.oldPrice),
              newPrice: rpNum(it.newPrice),
            });
            done++;
          } catch (e) {
            failed = `${it.product}: ${e.message}`;
            break;
          }
        }
      }, AFFECTS.return);
      if (failed) {
        toast(
          `Сохранено ${done} из ${list.length}. Не получилось — ${failed}`,
          "err",
        );
        setRp((f) => ({
          ...f,
          items: [...list.slice(done), { ...emptyRpItem }],
        }));
        return;
      }
      toast(`Переоценка сохранена: −${fmtM(rpTotal)}`, "ok");
      setRp(null);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  // =========================
  // ЧТО КЛИЕНТ ОБЫЧНО БЕРЁТ
  // =========================
  // Смотрим последние заказы: что берёт часто, сколько обычно,
  // и чего не было в последнем заказе — это и предлагаем.
  const normName = (x) =>
    String(x || "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .replace(/ё/g, "е");
  const imageByProduct = useMemo(() => {
    const m = {};
    arr(store.prices).forEach((p) => {
      const img = p.image || p.imageUrl || p.photo || "";
      if (p.product && img) m[normName(p.product)] = img;
    });
    return m;
  }, [store.prices]);
  // Скидка 3%: итоги по периодам 16–15 (только Кубаныч ДФ и Элдияр ДФ)
  const discountPeriods = useMemo(() => {
    const nm = String(client || "")
      .trim()
      .toLowerCase();
    // у обоих показываем каждый период 16–15: заказано, оплачено, сколько должен
    const irregular = false;
    if (!nm.includes("элдияр") && !nm.includes("кубаныч")) return null;
    const MS = [
      "янв",
      "фев",
      "мар",
      "апр",
      "мая",
      "июн",
      "июл",
      "авг",
      "сен",
      "окт",
      "ноя",
      "дек",
    ];
    const parse = (str) => {
      const [dd, mm, yy] = String(str || "")
        .split(" ")[0]
        .split(".")
        .map(Number);
      return dd && mm && yy ? { dd, mm, yy } : null;
    };
    const keyOf = (t) => {
      let y = t.yy;
      let m = t.mm;
      if (t.dd < 16) {
        m -= 1;
        if (m === 0) {
          m = 12;
          y -= 1;
        }
      }
      return `${y}-${String(m).padStart(2, "0")}`;
    };
    const label = (key) => {
      const [y, m] = key.split("-").map(Number);
      const ny = m === 12 ? y + 1 : y;
      const n2 = m === 12 ? 1 : m + 1;
      return `16 ${MS[m - 1]} ${y} – 15 ${MS[n2 - 1]} ${ny}`;
    };
    const SINCE = 20260916;
    const num = (t) => t.yy * 10000 + t.mm * 100 + t.dd;
    const per = {};
    const row = (k) => per[k] || (per[k] = { orders: 0, paid: 0 });
    groups.forEach((g) => {
      const t = parse(g.deliveryDate || g.orderDate);
      if (!t || num(t) < SINCE) return;
      row(keyOf(t)).orders += orderEffectiveTotal(g, stockOutMap, notFitMap);
    });
    arr(allClientPayments).forEach((p) => {
      const t = parse(p.paymentDate);
      if (!t || num(t) < SINCE) return;
      row(keyOf(t)).paid += Number(p.amount || 0);
    });
    let carry = 0;
    const rows = Object.keys(per)
      .sort()
      .map((k) => {
        const r = per[k];
        const due = r.orders * 0.97;
        const diff = due - r.paid - carry;
        const out = {
          key: k,
          label: label(k),
          orders: r.orders,
          due,
          paid: r.paid,
          carryIn: carry,
          diff,
        };
        carry = diff < 0 ? -diff : 0;
        return out;
      })
      .reverse();
    if (!rows.length) return null;
    const orders = rows.reduce((s, r) => s + r.orders, 0);
    const paid = rows.reduce((s, r) => s + r.paid, 0);
    return {
      irregular,
      rows,
      orders,
      due: orders * 0.97,
      paid,
      left: orders * 0.97 - paid,
    };
  }, [groups, allClientPayments, client, stockOutMap, notFitMap]);

  const usual = useMemo(() => {
    const WINDOW = 20; // последних заказов
    const list = [...groups]
      .filter((g) => String(g.status || "") !== "Отменён")
      .sort(
        (a, b) =>
          parseDate(b.deliveryDate || b.orderDate) -
          parseDate(a.deliveryDate || a.orderDate),
      )
      .slice(0, WINDOW);
    const total = list.length;
    if (total < 2) return null;
    const dayOf = (d) =>
      String(d || "")
        .trim()
        .split(" ")[0];
    const map = new Map();
    list.forEach((g, gi) => {
      const seen = new Set();
      g.rows.forEach((r) => {
        const name = String(r.product || "").trim();
        const q = Number(r.quantity || 0);
        if (!name || !(q > 0)) return;
        const k = `${g.oid}::${name}`;
        const short =
          Math.min(q, Number(stockOutMap.get(k) || 0)) +
          Number(notFitMap.get(k) || 0);
        const m =
          map.get(name) ||
          map
            .set(name, {
              name,
              orders: 0,
              totalQty: 0,
              qtys: [],
              idx: gi,
              lastQty: q,
              lastDate: "",
              lastShort: 0,
            })
            .get(name);
        m.totalQty += q;
        if (!seen.has(name)) {
          seen.add(name);
          m.orders += 1;
          m.qtys.push(q);
          if (gi <= m.idx) {
            m.idx = gi;
            m.lastQty = q;
            m.lastDate = dayOf(g.deliveryDate || g.orderDate);
            m.lastShort = short;
          }
        }
      });
    });
    const median = (arr2) => {
      const a = [...arr2].sort((x, y) => x - y);
      const h = a.length >> 1;
      return a.length % 2 ? a[h] : Math.round((a[h - 1] + a[h]) / 2);
    };
    // что клиент возвращал — такое не считаем «любимым» и не предлагаем
    const retBy = {};
    arr(clientReturns).forEach((r) => {
      const k = normName(r.product);
      retBy[k] = (retBy[k] || 0) + Number(r.quantity || 0);
    });
    const items = [...map.values()]
      .filter((m) => m.orders >= 2 && m.orders / total >= 0.1)
      .map((m) => ({
        ...m,
        typical: median(m.qtys),
        inLast: m.idx === 0,
        missed: m.idx, // сколько последних заказов подряд не брал
        returned: retBy[normName(m.name)] || 0,
      }))
      .sort((a, b) => b.totalQty - a.totalQty || b.orders - a.orders)
      .map((m, rank) => ({
        ...m,
        // золотом — три товара, которых клиент берёт больше всего (по штукам)
        popular: !m.returned && rank < 3,
        suggest:
          !m.returned &&
          m.idx > 0 &&
          m.idx >= Math.max(1, Math.round(total / m.orders)),
      }));
    return { total, items };
  }, [groups, stockOutMap, notFitMap, clientReturns]);

  return (
    <>
      <button
        onClick={onBack}
        style={{
          background: "var(--s2)",
          border: "1px solid var(--b1)",
          borderRadius: 8,
          padding: "7px 12px",
          color: "var(--text)",
          fontSize: 13,
          cursor: "pointer",
          marginBottom: 14,
        }}
      >
        ← Назад к клиентам
      </button>

      <h2
        style={{
          fontSize: isMobile ? 16 : 18,
          fontWeight: 600,
          marginBottom: 14,
          wordBreak: "break-word",
        }}
      >
        {client || "Клиент"}
      </h2>

      {/* =========================
          KPI
      ========================= */}

      <div style={kpiGrid}>
        {clientOpening.length > 0 && (
          <KPI label="Нач. остаток" value={fmtM(openingSum)} color="#d29922" />
        )}

        <KPI label="Заказано" value={fmtM(totalSum)} color="var(--accent)" />

        {discountSum > 0.5 && (
          <KPI
            label="Скидка 3%"
            value={`−${fmtM(discountSum)}`}
            color="var(--yellow)"
          />
        )}

        <KPI label="Оплачено нам" value={fmtM(paidSum)} color="var(--green)" />

        <KPI label="Возвраты" value={fmtM(retRealSum)} color="var(--yellow)" />

        {repSum > 0 && (
          <>
            <KPI
              label="Долг до переоценки"
              value={fmtM(debt + repSum)}
              color="var(--muted)"
            />
            <KPI
              label="Снижение цен"
              value={`−${fmtM(repSum)}`}
              color="var(--accent)"
            />
          </>
        )}

        {(repSum <= 0 || offsetSum > 0) && (
          <KPI label="Через зачёт" value={fmtM(offsetSum)} color="#a371f7" />
        )}

        <KPI
          label="Долг по заказам"
          value={fmtM(ordersDebt)}
          color={ordersDebt > 0 ? "var(--red)" : "var(--green)"}
        />

        <KPI
          label="Текущий долг"
          value={fmtM(debt)}
          color={debt > 0 ? "var(--red)" : "var(--green)"}
        />

        {weOwe > 0 && (
          <KPI
            label="Переплата — мы должны клиенту"
            value={fmtM(weOwe)}
            color="#d29922"
          />
        )}
      </div>

      <Toolbar>
        <Btn variant="primary" onClick={() => setCreateOpen(true)}>
          + Новый заказ
        </Btn>
        <Btn variant="green" onClick={() => openModal("payment")}>
          💵 Внести оплату
        </Btn>
        <Btn variant="purple" onClick={() => openModal("offset")}>
          🔁 Зачёт поставщику
        </Btn>
        <Btn
          variant="ghost"
          onClick={() =>
            setRp({ date: todayString(), items: [{ ...emptyRpItem }] })
          }
        >
          💲 Переоценка остатка
        </Btn>
        <Btn variant="ghost" onClick={() => setCp({ product: "", price: "" })}>
          🏷 Цены клиента
        </Btn>
        <Btn
          variant="ghost"
          onClick={() => {
            setForm({});
            setModal("opening");
          }}
        >
          📌 Начальный остаток
        </Btn>
        <Btn variant="ghost" onClick={() => setStatementOpen(true)}>
          📄 Акт сверки / отправить
        </Btn>
        <Btn
          variant="danger"
          onClick={removeClientAll}
          style={{ marginLeft: "auto" }}
        >
          🗑 Удалить клиента
        </Btn>
      </Toolbar>

      {/* =========================
          ВОЗВРАТЫ
      ========================= */}

      {realReturns.length > 0 && (
        <>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              margin: "22px 0 10px",
            }}
          >
            История возвратов
          </div>

          <TableWrap title="Возвраты" count={`${realReturns.length} записей`}>
            <thead>
              <tr
                style={{
                  background: "var(--s2)",
                }}
              >
                {["Товар", "Кол-во", "Цена", "Сумма"].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </thead>

            <tbody>
              {realReturns.map((r, i) => (
                <TR key={i}>
                  <TD>{r.product}</TD>

                  <TD>
                    <span
                      style={{
                        fontFamily: "JetBrains Mono,monospace",
                        fontSize: 12.5,
                      }}
                    >
                      {r.quantity}
                    </span>
                  </TD>

                  <TD>
                    <MoneyCell n={r.price} />
                  </TD>

                  <TD>
                    <MoneyCell n={r.amount} pos={false} />
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        </>
      )}

      {repRows.length > 0 && (
        <>
          <div style={{ fontSize: 13, fontWeight: 600, margin: "22px 0 10px" }}>
            Переоценка цен (остатки по старым ценам)
          </div>
          <TableWrap
            title="💲 Переоценки"
            count={`долг уменьшен на ${fmtM(repSum)}`}
          >
            <thead>
              <tr style={{ background: "var(--s2)" }}>
                {["Дата", "Товар", "Кол-во", "Разница в цене", "Минус", ""].map(
                  (h, i) => (
                    <TH key={i}>{h}</TH>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {repRows.map((r, i) => (
                <TR key={r.id || i}>
                  <TD style={{ color: "var(--muted)" }}>
                    {String(r.date || "").split(" ")[0]}
                  </TD>
                  <TD>
                    <b>{String(r.product || "").replace("Переоценка: ", "")}</b>
                  </TD>
                  <TD>
                    <span
                      style={{
                        fontFamily: "JetBrains Mono,monospace",
                        fontSize: 12.5,
                      }}
                    >
                      {r.quantity}
                    </span>
                  </TD>
                  <TD>
                    <MoneyCell n={r.price} />
                  </TD>
                  <TD>
                    <MoneyCell n={r.amount} pos={false} />
                  </TD>
                  <TD>
                    <IconBtn
                      title="Удалить"
                      color="var(--red)"
                      onClick={() => removeRep(r)}
                    >
                      🗑
                    </IconBtn>
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        </>
      )}

      {/* Деньги по периодам со скидкой 3% — Кубаныч ДФ, Элдияр ДФ */}
      {discountPeriods && (
        <div style={{ marginTop: 22 }}>
          <TableWrap
            title="💰 Деньги по периодам (скидка 3%)"
            count="каждый месяц с 16-го по 15-е"
          >
            <thead>
              <tr style={{ background: "var(--s2)" }}>
                {[
                  "Период",
                  "Заказано",
                  "После скидки 3%",
                  ...(discountPeriods.irregular ? [] : ["Оплачено", "Остаток"]),
                ].map((h) => (
                  <TH key={h}>{h}</TH>
                ))}
              </tr>
            </thead>
            <tbody>
              {discountPeriods.rows.map((r) => (
                <TR key={r.key}>
                  <TD>{r.label}</TD>
                  <TD>{fmtM(r.orders)}</TD>
                  <TD>{fmtM(r.due)}</TD>
                  {discountPeriods.irregular ? null : <TD>{fmtM(r.paid)}</TD>}
                  {discountPeriods.irregular ? null : (
                    <TD>
                      <span
                        style={{
                          fontWeight: 600,
                          color:
                            r.diff > 0
                              ? "var(--red)"
                              : r.diff < 0
                                ? "var(--green)"
                                : "inherit",
                        }}
                      >
                        {r.diff > 0
                          ? "должен "
                          : r.diff < 0
                            ? "переплата "
                            : ""}
                        {fmtM(Math.abs(r.diff))}
                      </span>
                      {r.carryIn > 0 && (
                        <div style={{ fontSize: 11, color: "var(--muted)" }}>
                          учтена переплата {fmtM(r.carryIn)}
                        </div>
                      )}
                    </TD>
                  )}
                </TR>
              ))}
              <TR>
                <TD>
                  <b>Всего</b>
                </TD>
                <TD>
                  <b>{fmtM(discountPeriods.orders)}</b>
                </TD>
                <TD>
                  <b>{fmtM(discountPeriods.due)}</b>
                </TD>
                {discountPeriods.irregular ? null : (
                  <TD>
                    <b>{fmtM(discountPeriods.paid)}</b>
                  </TD>
                )}
                {discountPeriods.irregular ? null : (
                  <TD>
                    <b>
                      {discountPeriods.left > 0
                        ? "должен "
                        : discountPeriods.left < 0
                          ? "переплата "
                          : ""}
                      {fmtM(Math.abs(discountPeriods.left))}
                    </b>
                  </TD>
                )}
              </TR>
            </tbody>
          </TableWrap>
          {discountPeriods.irregular && (
            <div
              style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 6 }}
            >
              Оплачено всего:{" "}
              <b style={{ color: "var(--green)" }}>
                {fmtM(discountPeriods.paid)}
              </b>{" "}
              · {discountPeriods.left < 0 ? "Переплата" : "Остаток долга"}:{" "}
              <b>{fmtM(Math.abs(discountPeriods.left))}</b>
            </div>
          )}
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
            Период — по дате доставки. Сумма заказа — за вычетом возвратов, «нет
            в наличии» и «не поместилось». Начальный остаток не учитывается.
          </div>
        </div>
      )}

      {usual && usual.items.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <TableWrap
            title="🛒 Что обычно берёт"
            count={`по последним ${usual.total} заказам`}
          >
            <thead>
              <tr style={{ background: "var(--s2)" }}>
                {[
                  "Товар",
                  "Взял всего",
                  "Обычно за раз",
                  "Последний раз",
                  "",
                ].map((h, i) => (
                  <TH key={i}>{h}</TH>
                ))}
              </tr>
            </thead>
            <tbody>
              {usual.items.map((m) => (
                <TR
                  key={m.name}
                  bgColor={m.popular ? "rgba(212,160,23,0.14)" : undefined}
                >
                  <TD>
                    <div
                      style={{ display: "flex", alignItems: "center", gap: 10 }}
                    >
                      <ProductThumb
                        src={imageByProduct[normName(m.name)]}
                        size={32}
                      />
                      <b>{m.name}</b>
                    </div>
                  </TD>
                  <TD style={{ color: "var(--muted)" }}>
                    <b style={{ color: "var(--text)" }}>
                      {m.totalQty.toLocaleString()} шт
                    </b>{" "}
                    · {m.orders} из {usual.total} зак.
                  </TD>
                  <TD>
                    <span
                      style={{
                        fontFamily: "JetBrains Mono,monospace",
                        fontSize: 12.5,
                      }}
                    >
                      {m.typical} шт
                    </span>
                  </TD>
                  <TD style={{ color: "var(--muted)" }}>
                    {m.lastDate} · {m.lastQty} шт
                  </TD>
                  <TD>
                    {m.returned > 0 ? (
                      <span style={{ color: "var(--red)", fontSize: 12 }}>
                        возвращал {m.returned} шт
                      </span>
                    ) : m.suggest ? (
                      <span
                        style={{
                          color: "var(--accent)",
                          fontWeight: 600,
                          fontSize: 12,
                        }}
                      >
                        предложить
                      </span>
                    ) : m.lastShort > 0 ? (
                      <span style={{ color: "var(--red)", fontSize: 12 }}>
                        недовезли {m.lastShort}
                      </span>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </TableWrap>
        </div>
      )}

      {/* =========================
          ЛЕНТА + ЗАКАЗЫ
      ========================= */}

      <div
        style={{
          display: "flex",
          flexDirection: isMobile ? "column" : "row",
          gap: "20px",
        }}
      >
        <div
          style={{
            minWidth: 0,
            order: isMobile ? 2 : 0,
            width: isMobile ? "100%" : undefined,
          }}
        >
          {feed.length > 0 && (
            <>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  margin: "22px 0 10px",
                }}
              >
                Лента платежей и зачётов ({feed.length})
              </div>

              {feed.map((entry, i) => (
                <LedgerEntry
                  key={`${entry.kind}_${entry.id ?? i}`}
                  entry={entry}
                  onEdit={entry.id ? handleEditEntry : null}
                  onDelete={entry.id ? handleDeleteEntry : null}
                />
              ))}
            </>
          )}
        </div>

        <div
          style={{
            minWidth: 0,
            order: isMobile ? 1 : 0,
            width: isMobile ? "100%" : undefined,
            flex: isMobile ? "none" : "1 1 0",
          }}
        >
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              margin: "18px 0 10px",
            }}
          >
            История заказов
          </div>

          {groups.length === 0 ? (
            <div
              style={{
                ...S.card,
                padding: 40,
                textAlign: "center",
                color: "var(--muted)",
              }}
            >
              Нет заказов
            </div>
          ) : (
            monthSections.map((m, idx) => {
              const isOpen = expandedMonths[m.key] ?? idx === 0;
              return (
                <div key={m.key} style={{ marginBottom: 14 }}>
                  <div
                    onClick={() =>
                      setExpandedMonths((o) => ({ ...o, [m.key]: !isOpen }))
                    }
                    style={{
                      ...S.card,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      flexWrap: "wrap",
                      gap: 10,
                      padding: "12px 16px",
                      cursor: "pointer",
                      borderLeft: "4px solid var(--accent)",
                      marginBottom: isOpen ? 10 : 0,
                    }}
                  >
                    <div style={{ fontSize: 15, fontWeight: 700 }}>
                      {m.key === "—" ? "Без даты" : monthTitle(m.key)}
                    </div>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: isMobile ? 10 : 16,
                        alignItems: "center",
                        fontSize: 12.5,
                      }}
                    >
                      <span style={{ color: "var(--muted)" }}>
                        заказов:{" "}
                        <b style={{ color: "var(--text)" }}>
                          {m.groups.length}
                        </b>
                      </span>
                      <span style={{ color: "var(--muted)" }}>
                        сумма:{" "}
                        <b style={{ color: "var(--accent)" }}>{fmtM(m.sum)}</b>
                      </span>
                      {m.debt > 0 && (
                        <span style={{ color: "var(--muted)" }}>
                          долг:{" "}
                          <b style={{ color: "var(--red)" }}>{fmtM(m.debt)}</b>
                        </span>
                      )}
                      <span style={{ color: "var(--muted)" }}>
                        {isOpen ? "▲" : "▼"}
                      </span>
                    </div>
                  </div>
                  {isOpen &&
                    m.groups.map((g) => (
                      <OrderCard
                        key={g.oid}
                        group={g}
                        prices={store.prices}
                        stockOutMap={stockOutMap}
                        notFitMap={notFitMap}
                        isMobile={isMobile}
                        onOpen={setOpenOrder}
                      />
                    ))}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Индивидуальные цены клиента */}
      <Modal
        open={!!cp}
        onClose={() => !saving && setCp(null)}
        title={`Цены клиента: ${client}`}
        subtitle="Новые заказы этого клиента пойдут по этим ценам, у остальных — по каталогу. Старые заказы не меняются"
        footer={
          <Btn variant="ghost" onClick={() => setCp(null)} disabled={saving}>
            Закрыть
          </Btn>
        }
      >
        {cp && (
          <>
            {myPrices.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                {myPrices.map((m) => (
                  <div
                    key={m.product}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 0",
                      borderBottom: "1px solid var(--b1)",
                      fontSize: 13,
                    }}
                  >
                    <b style={{ flex: 1 }}>{m.product}</b>
                    <span style={{ color: "var(--muted)" }}>
                      каталог {fmtM(m.base)}
                    </span>
                    <b style={{ fontFamily: "JetBrains Mono,monospace" }}>
                      {fmtM(m.price)}
                    </b>
                    <IconBtn
                      title="Убрать (вернуть цену каталога)"
                      color="var(--red)"
                      onClick={() => saveCp(m.product, 0)}
                    >
                      🗑
                    </IconBtn>
                  </div>
                ))}
              </div>
            )}
            <div
              style={{
                display: "flex",
                gap: 8,
                alignItems: "flex-end",
                flexWrap: "wrap",
              }}
            >
              <div style={{ flex: 2, minWidth: 170 }}>
                <Field label="Товар">
                  <SelectField
                    value={cp.product}
                    onChange={(v) => setCp({ ...cp, product: v })}
                    options={catalog.map((p) => ({
                      value: p.product,
                      label: `${p.product} — каталог ${p.price}`,
                    }))}
                    placeholder="— выберите —"
                  />
                </Field>
              </div>
              <div style={{ flex: 1, minWidth: 90 }}>
                <Field label="Цена для клиента">
                  <TextInput
                    inputMode="decimal"
                    value={cp.price}
                    onChange={(e) =>
                      setCp({
                        ...cp,
                        price: e.target.value.replace(/[^\d.,]/g, ""),
                      })
                    }
                  />
                </Field>
              </div>
              <Btn
                variant="primary"
                loading={saving}
                onClick={() => saveCp(cp.product, cp.price)}
                style={{ marginBottom: 12 }}
              >
                Сохранить
              </Btn>
            </div>
          </>
        )}
      </Modal>

      {/* Переоценка остатка */}
      <Modal
        open={!!rp}
        onClose={() => !saving && setRp(null)}
        title={`Переоценка остатка: ${client}`}
        subtitle="Цена упала — долг уменьшится на разницу по тем штукам, что у клиента остались"
        footer={
          <>
            <Btn variant="ghost" onClick={() => setRp(null)} disabled={saving}>
              Отмена
            </Btn>
            <Btn variant="primary" onClick={saveRp} loading={saving}>
              Сохранить
            </Btn>
          </>
        }
      >
        {rp && (
          <>
            <Field label="Дата" hint="С какого числа действует новая цена">
              <DateField
                value={rp.date}
                onChange={(v) => setRp({ ...rp, date: v })}
              />
            </Field>
            {rp.items.map((it, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "flex-end",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ flex: 2, minWidth: 150 }}>
                  <Field label={i === 0 ? "Товар" : ""}>
                    <SelectField
                      value={it.product}
                      onChange={(v) =>
                        setRpItem(i, {
                          product: v,
                          oldPrice: it.oldPrice || String(rpProducts[v] || ""),
                        })
                      }
                      options={rpNames.filter(
                        (k) =>
                          k === it.product ||
                          !rp.items.some((x) => x.product === k),
                      )}
                      placeholder="— выберите —"
                    />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: 70 }}>
                  <Field label={i === 0 ? "Осталось, шт" : ""}>
                    <TextInput
                      inputMode="numeric"
                      value={it.quantity}
                      onChange={(e) =>
                        setRpItem(i, {
                          quantity: e.target.value.replace(/\D/g, ""),
                        })
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: 70 }}>
                  <Field label={i === 0 ? "Была" : ""}>
                    <TextInput
                      inputMode="decimal"
                      value={it.oldPrice}
                      onChange={(e) =>
                        setRpItem(i, {
                          oldPrice: e.target.value.replace(/[^\d.,]/g, ""),
                        })
                      }
                    />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: 70 }}>
                  <Field label={i === 0 ? "Стала" : ""}>
                    <TextInput
                      inputMode="decimal"
                      value={it.newPrice}
                      onChange={(e) =>
                        setRpItem(i, {
                          newPrice: e.target.value.replace(/[^\d.,]/g, ""),
                        })
                      }
                    />
                  </Field>
                </div>
                {rp.items.length > 1 && (
                  <Btn
                    size="sm"
                    variant="ghost"
                    style={{ marginBottom: 12 }}
                    onClick={() =>
                      setRp((f) => ({
                        ...f,
                        items: f.items.filter((_, j) => j !== i),
                      }))
                    }
                  >
                    ✕
                  </Btn>
                )}
              </div>
            ))}
            <div style={{ fontSize: 13, marginTop: 6 }}>
              Долг клиента уменьшится на <b>{fmtM(rpTotal)}</b>
            </div>
          </>
        )}
      </Modal>

      {/* Оплата */}
      <Modal
        open={modal === "payment"}
        onClose={() => !saving && setModal(null)}
        title={form.id ? "Изменить оплату" : `Оплата: ${client}`}
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setModal(null)}
              disabled={saving}
            >
              Отмена
            </Btn>
            <Btn variant="green" onClick={saveModal} loading={saving}>
              Сохранить
            </Btn>
          </>
        }
      >
        <Field label="Дата">
          <DateField
            value={form.date}
            onChange={(v) => setForm({ ...form, date: v })}
          />
        </Field>
        <Field
          label="Сумма, сом"
          hint="Оплата закрывает заказы (старые первыми)"
        >
          <TextInput
            inputMode="numeric"
            value={form.amount || ""}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
          />
        </Field>
      </Modal>

      {/* Взаимозачёт */}
      <Modal
        open={modal === "offset"}
        onClose={() => !saving && setModal(null)}
        title={form.id ? "Изменить взаимозачёт" : `Взаимозачёт: ${client}`}
        subtitle="Клиент отдал деньги напрямую нашему поставщику"
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setModal(null)}
              disabled={saving}
            >
              Отмена
            </Btn>
            <Btn variant="purple" onClick={saveModal} loading={saving}>
              Провести зачёт
            </Btn>
          </>
        }
      >
        <Field label="Поставщик">
          {form.id ? (
            <TextInput value={form.supplier} disabled />
          ) : (
            <SelectField
              value={form.supplier || ""}
              onChange={(v) => setForm({ ...form, supplier: v })}
              options={suppliersList.map((s) => s.name).filter(Boolean)}
              placeholder="— выберите —"
            />
          )}
        </Field>
        <Field label="Дата">
          <DateField
            value={form.date}
            onChange={(v) => setForm({ ...form, date: v })}
          />
        </Field>
        <Field label="Сумма, сом">
          <TextInput
            inputMode="numeric"
            value={form.amount || ""}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
          />
        </Field>
        <Field label="За что">
          <TextInput
            placeholder="например: за муку"
            value={form.comment || ""}
            onChange={(e) => setForm({ ...form, comment: e.target.value })}
          />
        </Field>
      </Modal>

      {modal === "opening" && (
        <OpeningBalanceModal
          open
          type="client"
          fixedName={client}
          entry={form.entry}
          onClose={() => setModal(null)}
        />
      )}

      {statementOpen && (
        <StatementModal
          open
          onClose={() => setStatementOpen(false)}
          client={client}
          market={clientMarket}
          groups={groups}
          payments={directPayments}
          offsets={clientOffsets}
          returns={clientReturns}
          opening={clientOpening}
          stockOutMap={stockOutMap}
          notFitMap={notFitMap}
          totalDebt={debt}
        />
      )}

      {createOpen && (
        <CreateOrderModal
          open
          onClose={() => setCreateOpen(false)}
          defaultClient={client}
        />
      )}

      {openOrder && (
        <OrderDetailModal
          group={groups.find((g) => g.oid === openOrder.oid) || openOrder}
          onClose={() => setOpenOrder(null)}
        />
      )}
    </>
  );
}
