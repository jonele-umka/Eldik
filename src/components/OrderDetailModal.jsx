// Карточка заказа со всем функционалом мобильного orderDetail:
// правка состава, статус, оплаты, возвраты, удаление, печать накладной.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  Btn,
  IconBtn,
  Field,
  TextInput,
  DateField,
  SelectField,
  todayString,
} from "./Form.jsx";
import { useData, AFFECTS } from "../store/DataContext.jsx";
import { useUI } from "../store/UIContext.jsx";
import { ProductThumb } from "./UI.jsx";
import {
  addOrderRow,
  deleteOrder,
  deleteOrderRow,
  deletePayment,
  savePayment,
  saveReturn,
  setNotFit,
  setStockOut,
  updateOrder,
  updateOrderHeader,
  saveOrderBatch,
  updatePayment,
  updateStatus,
} from "../services/api.js";
import { priceOf } from "../utils/promo.js";
import { fmtM } from "../utils/index.js";
import { printInvoice } from "../utils/invoice.js";

const norm = (s) =>
  String(s || "")
    .trim()
    .toLowerCase();

// Общий компактный ввод количества для отметок "не хватает"/"не
// поместилось" — прямо в заказе, чтобы не бегать на страницу
// Производство, если нужно снять отметку (например, товар на самом деле
// есть/увезли, отметили по ошибке) или поправить количество.
function QtyQuickEditor({ qty, busy, onSave, clearLabel }) {
  const [val, setVal] = useState(String(qty || ""));
  useEffect(() => setVal(String(qty || "")), [qty]);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        flexWrap: "wrap",
      }}
    >
      <input
        type="number"
        min="0"
        inputMode="numeric"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onSave(Math.max(0, parseInt(val, 10) || 0));
        }}
        style={{
          width: 52,
          textAlign: "center",
          background: "var(--s1)",
          border: "1px solid var(--b1)",
          borderRadius: 7,
          color: "var(--text)",
          padding: "3px 4px",
          fontFamily: "JetBrains Mono, monospace",
          fontSize: 12,
        }}
      />
      <Btn
        size="sm"
        variant="ghost"
        loading={busy}
        onClick={() => onSave(Math.max(0, parseInt(val, 10) || 0))}
      >
        Обновить
      </Btn>
      <Btn size="sm" variant="ghost" loading={busy} onClick={() => onSave(0)}>
        {clearLabel}
      </Btn>
    </div>
  );
}

const lblWrap = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  alignItems: "center",
};
const lblCap = {
  fontSize: 10,
  color: "var(--muted)",
  textTransform: "uppercase",
  letterSpacing: ".04em",
};

export default function OrderDetailModal({ group, onClose }) {
  const { data, mutate, refresh } = useData();
  const { toast, confirm } = useUI();

  const clients = Array.isArray(data.clients) ? data.clients : [];
  const prices = Array.isArray(data.prices) ? data.prices : [];
  const allPayments = Array.isArray(data.payments) ? data.payments : [];
  const allReturns = Array.isArray(data.returns) ? data.returns : [];
  const allStockOuts = Array.isArray(data.stockOuts) ? data.stockOuts : [];
  const allNotFits = Array.isArray(data.notFits) ? data.notFits : [];

  // key "ID заказа::товар" -> сколько не хватает (шт) — та же отметка, что
  // и на странице развозки. Привязана к КОНКРЕТНОМУ заказу, а не просто
  // к дате+товару, чтобы разных клиентов с одним товаром на одну дату
  // доставки не путать.
  const stockOutMap = useMemo(() => {
    const m = new Map();
    allStockOuts.forEach((r) => {
      if (r.orderId && r.product && Number(r.qty) > 0)
        m.set(`${r.orderId}::${r.product}`, Number(r.qty));
    });
    return m;
  }, [allStockOuts]);

  // Отдельная отметка "не поместилось" (товар был в наличии, но физически
  // не увезли в развозке — машина/место закончилось) — независимая от
  // "не хватает", свой лист и свой ключ, чтобы не путать причины.
  const notFitMap = useMemo(() => {
    const m = new Map();
    allNotFits.forEach((r) => {
      if (r.orderId && r.product && Number(r.qty) > 0)
        m.set(`${r.orderId}::${r.product}`, Number(r.qty));
    });
    return m;
  }, [allNotFits]);

  const [market, setMarket] = useState(group.market || "");
  const [client, setClient] = useState(group.client || "");
  const [orderDate, setOrderDate] = useState(
    (group.orderDate || "").split(" ")[0],
  );
  const [deliveryDate, setDeliveryDate] = useState(
    (group.deliveryDate || "").split(" ")[0],
  );
  const [status, setStatus] = useState(group.status || "Новый");
  const [rows, setRows] = useState(() =>
    group.rows.map((r) => ({
      id: r.id,
      product: r.product,
      quantity: String(r.paidQuantity ?? r.quantity ?? 0),
      comment: r.comment || "",
      oldBox: !!r.oldBox,
      oldBoxColor: r.oldBoxColor || "",
      price: Number(r.price) > 0 ? String(r.price) : "",
    })),
  );
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [stockOutBusy, setStockOutBusy] = useState(() => new Set());
  const [notFitBusy, setNotFitBusy] = useState(() => new Set());

  // Снимок исходных значений на момент открытия — чтобы при сохранении
  // отправлять на бэкенд только то, что реально поменяли, а не всё подряд.
  const initialHeaderRef = useRef({
    market: group.market || "",
    client: group.client || "",
    orderDate: (group.orderDate || "").split(" ")[0],
    deliveryDate: (group.deliveryDate || "").split(" ")[0],
    status: group.status || "Новый",
  });
  const initialRowsByIdRef = useRef(
    new Map(
      group.rows.map((r) => [
        String(r.id),
        {
          product: r.product,
          quantity: String(r.paidQuantity ?? r.quantity ?? 0),
          comment: r.comment || "",
          oldBox: !!r.oldBox,
          oldBoxColor: r.oldBoxColor || "",
          price: Number(r.price) > 0 ? String(r.price) : "",
        },
      ]),
    ),
  );

  // формы
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState(todayString());
  const [editingPay, setEditingPay] = useState(null);
  const [retProduct, setRetProduct] = useState("");
  const [retQty, setRetQty] = useState("1");
  const [addProduct, setAddProduct] = useState("");

  const markets = useMemo(
    () => [...new Set(clients.map((c) => c.market).filter(Boolean))].sort(),
    [clients],
  );
  const marketClients = useMemo(
    () => clients.filter((c) => c.market === market).map((c) => c.name),
    [clients, market],
  );

  const priceRowOf = (product) => prices.find((p) => p.product === product);

  // Коробочные (обычные, штучные) товары — по алфавиту сверху; весовые
  // (с ценой "своя тара") — как есть, снизу.
  const isWeightedProduct = (p) =>
    Number(p?.ownBoxPrice || 0) > 0 ||
    (Number(p?.ownBoxPriceWhite || 0) > 0 &&
      Number(p?.ownBoxPriceDark || 0) > 0);
  const sortedProducts = useMemo(() => {
    const boxed = prices
      .filter((p) => !isWeightedProduct(p))
      .sort((a, b) => String(a.product).localeCompare(String(b.product), "ru"));
    const weighted = prices.filter((p) => isWeightedProduct(p));
    return [...boxed, ...weighted];
  }, [prices]);
  const priceFor = (product) => priceOf(priceRowOf(product), market, client);
  // Цена строки заказа с учётом "своей тары" (клиент забирает без нашей
  // коробки — обычно чуть дешевле; применимо только если в каталоге для
  // товара задана ownBoxPrice).
  const priceForRow = (row) => {
    if (Number(row.price) > 0) return Number(row.price);
    const c = priceRowOf(row.product);
    const base = priceOf(c, market, client);
    const pd = Number(c?.priceDark || 0);
    const delta = pd > 0 ? pd - Number(c?.price || 0) : 0;
    const dark = row.oldBoxColor === "dark";
    if (row.oldBox) {
      const own = Number(c?.ownBoxPrice || 0);
      const w = Number(c?.ownBoxPriceWhite || 0);
      const d = Number(c?.ownBoxPriceDark || 0);
      if (row.oldBoxColor === "white" && w > 0) return w;
      if (dark && d > 0) return d;
      if (own > 0) return dark ? own + delta : own;
      return base;
    }
    return dark && pd > 0 ? pd : base;
  };

  // Товары, у которых старая коробка делится по цвету (белый/тёмный).
  const canColorSplit = (row) =>
    !!row &&
    Number(row.ownBoxPriceWhite || 0) > 0 &&
    Number(row.ownBoxPriceDark || 0) > 0;

  const orderPayments = useMemo(
    () =>
      allPayments.filter(
        (p) => String(p.orderId || "").trim() === String(group.oid).trim(),
      ),
    [allPayments, group.oid],
  );

  const returnedByProduct = useMemo(() => {
    const map = {};
    allReturns
      .filter((r) => norm(r.client) === norm(group.client))
      .forEach((r) => {
        const key = String(r.product || "").trim();
        if (!key) return;
        map[key] = (map[key] || 0) + Number(r.quantity || 0);
      });
    return map;
  }, [allReturns, group.client]);

  // Сколько по ЭТОМУ заказу уже возвращено: товар -> шт (возврат сам
  // раскладывается по заказам клиента, привязка — через ID заказа).
  const returnedInOrder = useMemo(() => {
    const map = {};
    allReturns
      .filter(
        (r) => String(r.orderId || "").trim() === String(group.oid).trim(),
      )
      .forEach((r) => {
        const key = String(r.product || "").trim();
        if (key) map[key] = (map[key] || 0) + Number(r.quantity || 0);
      });
    return map;
  }, [allReturns, group.oid]);

  // Всё, что клиент когда-либо заказывал (по ВСЕМ его заказам), а не только
  // товары этого заказа — возврат можно оформить на любой из них.
  // product -> сколько всего куплено.
  const clientBought = useMemo(() => {
    const map = {};
    const all = Array.isArray(data.orders) ? data.orders : [];
    all
      .filter((r) => norm(r.client) === norm(group.client))
      .forEach((r) => {
        const key = String(r.product || "").trim();
        if (!key) return;
        map[key] = (map[key] || 0) + Number(r.quantity || 0);
      });
    // страховка: если список заказов ещё не загрузился — хотя бы этот заказ
    if (!Object.keys(map).length) {
      rows.forEach((r) => {
        const key = String(r.product || "").trim();
        if (key) map[key] = (map[key] || 0) + Number(r.quantity || 0);
      });
    }
    return map;
  }, [data.orders, group.client, rows]);

  const totalSum = rows.reduce(
    (s, r) => s + (Number(r.quantity) || 0) * priceForRow(r),
    0,
  );

  // Сколько не хватает по каждой строке (та же отметка, что и на
  // странице развозки, привязана к ЭТОМУ заказу) — недостающие штуки не
  // должны входить в сумму чека и долг клиента.
  const missingQtyFor = (row) => {
    if (!row.product) return 0;
    const qty = Number(row.quantity) || 0;
    const missing = Number(
      stockOutMap.get(`${group.oid}::${row.product}`) || 0,
    );
    return Math.min(qty, missing);
  };
  // "Не поместилось" — товар БЫЛ в наличии, но физически не увезли
  // (место в развозке закончилось); отдельная отметка от "не хватает",
  // но тоже не должна входить в сумму чека. Урезаем остатком строки ПОСЛЕ
  // вычета "не хватает", чтобы вместе они не вычли больше самой строки.
  const notFitQtyFor = (row) => {
    if (!row.product) return 0;
    const qty = Number(row.quantity) || 0;
    const remaining = Math.max(0, qty - missingQtyFor(row));
    const notFit = Number(notFitMap.get(`${group.oid}::${row.product}`) || 0);
    return Math.min(remaining, notFit);
  };
  const stockOutDeduction = rows.reduce(
    (s, r) => s + missingQtyFor(r) * priceForRow(r),
    0,
  );
  const notFitDeduction = rows.reduce(
    (s, r) => s + notFitQtyFor(r) * priceForRow(r),
    0,
  );

  // Оплаты, прямо привязанные к этому заказу (оплачено прямо тут, в
  // карточке заказа) — всегда закрывают именно его, их сумма видна ниже
  // списком. Но есть ещё "непривязанные" оплаты/взаимозачёты клиента
  // (внесённые на странице клиента/должников без выбора заказа) —
  // distributeClientCredits уже распределил их по заказам клиента (от
  // старых к новым) и остатку, и записал итог в group.totalPaidAmount.
  // Раньше здесь учитывались только привязанные платежи напрямую, из-за
  // чего заказ, уже закрытый такой непривязанной оплатой, здесь всё
  // равно показывался неоплаченным — хотя на странице клиента и в
  // Должниках уже числился закрытым.
  const linkedPaidAmount = orderPayments.reduce(
    (s, p) => s + Number(p.amount || 0),
    0,
  );
  const paidAmount =
    group.totalPaidAmount !== undefined
      ? Number(group.totalPaidAmount || 0)
      : linkedPaidAmount;
  const unassignedPaidAmount = Math.max(0, paidAmount - linkedPaidAmount);
  const returnedAmount = Number(group.returnedAmount || 0);
  const netSum = Math.max(
    0,
    totalSum - returnedAmount - stockOutDeduction - notFitDeduction,
  );
  const debt = Math.max(0, netSum - paidAmount);
  // Оплачено больше, чем осталось после возврата — излишек засчитывается
  // в долги клиента по другим заказам (см. getDebtors в Code.gs).
  const overpaid = returnedAmount > 0 ? Math.max(0, paidAmount - netSum) : 0;

  /* ─── состав заказа ─── */
  const setRow = (i, patch) =>
    setRows((prev) =>
      prev.map((r, idx) => {
        if (idx !== i) return r;
        const resets =
          "product" in patch || "oldBox" in patch || "oldBoxColor" in patch;
        return {
          ...r,
          ...(resets && !("price" in patch) ? { price: "" } : {}),
          ...patch,
        };
      }),
    );

  const isNewRow = (row) => !row.id || String(row.id).startsWith("NEW_");
  const rowKey = (r) => String(r.id || r.product);
  const toggleSel = (r) =>
    setSelected((prev) => {
      const n = new Set(prev);
      const k = rowKey(r);
      n.has(k) ? n.delete(k) : n.add(k);
      return n;
    });

  // Удаление выбранных товаров — один запрос на все (новые, ещё не
  // сохранённые строки просто убираются из списка).
  const handleDeleteSelected = () => {
    const picked = rows.filter((r) => selected.has(rowKey(r)));
    if (!picked.length) return;
    if (picked.length >= rows.length)
      return toast("В заказе должен остаться хотя бы один товар", "err");
    confirm({
      title: `Удалить выбранные (${picked.length})?`,
      text: picked.map((r) => r.product).join(", "),
      danger: true,
      onConfirm: async () => {
        const ids = picked.filter((r) => !isNewRow(r)).map((r) => r.id);
        try {
          setBusy(true);
          if (ids.length)
            await mutate(
              () => saveOrderBatch({ orderId: group.oid, deleteIds: ids }),
              AFFECTS.order,
            );
          setRows((prev) => prev.filter((r) => !selected.has(rowKey(r))));
          setSelected(new Set());
          toast("Удалено: " + picked.length, "ok");
        } catch (e) {
          toast(e.message, "err");
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const handleAddProduct = () => {
    if (!addProduct) return;
    const splitCapable = canColorSplit(priceRowOf(addProduct));
    if (!splitCapable && rows.some((r) => r.product === addProduct))
      return toast("Этот товар уже в заказе", "err");
    setRows((prev) => [
      {
        id: "NEW_" + Date.now(),
        product: addProduct,
        quantity: "1",
        comment: "",
        oldBox: false,
        oldBoxColor: "",
      },
      ...prev,
    ]);
    setAddProduct("");
  };

  // Снять/поправить отметку "нет в наличии" прямо здесь, не уходя на
  // страницу Развозка — привязана к ID ЭТОГО заказа, так что не задевает
  // другие заказы с тем же товаром на ту же дату.
  const handleSetStockOut = async (product, qty) => {
    const key = `${group.oid}::${product}`;
    setStockOutBusy((prev) => new Set(prev).add(key));
    try {
      await mutate(
        () => setStockOut(group.oid, product, qty),
        ["stockOuts"],
        (prev) => {
          const list = Array.isArray(prev.stockOuts) ? prev.stockOuts : [];
          const idx = list.findIndex(
            (r) => r.orderId === group.oid && r.product === product,
          );
          let nextList;
          if (qty > 0) {
            const entry = { orderId: group.oid, product, qty };
            nextList =
              idx >= 0
                ? list.map((r, i) => (i === idx ? entry : r))
                : [...list, entry];
          } else {
            nextList = idx >= 0 ? list.filter((_, i) => i !== idx) : list;
          }
          return { ...prev, stockOuts: nextList };
        },
      );
      toast(
        qty > 0
          ? `Не хватает: ${qty} шт`
          : "Отметка снята — товар снова в наличии",
        "ok",
      );
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setStockOutBusy((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  // То же самое, но для отметки "не поместилось" — свой ключ в сторе
  // ("notFits"), чтобы не задевать "не хватает".
  const handleSetNotFit = async (product, qty) => {
    const key = `${group.oid}::${product}`;
    setNotFitBusy((prev) => new Set(prev).add(key));
    try {
      await mutate(
        () => setNotFit(group.oid, product, qty),
        ["notFits"],
        (prev) => {
          const list = Array.isArray(prev.notFits) ? prev.notFits : [];
          const idx = list.findIndex(
            (r) => r.orderId === group.oid && r.product === product,
          );
          let nextList;
          if (qty > 0) {
            const entry = { orderId: group.oid, product, qty };
            nextList =
              idx >= 0
                ? list.map((r, i) => (i === idx ? entry : r))
                : [...list, entry];
          } else {
            nextList = idx >= 0 ? list.filter((_, i) => i !== idx) : list;
          }
          return { ...prev, notFits: nextList };
        },
      );
      toast(
        qty > 0 ? `Не поместилось: ${qty} шт` : "Отметка снята — увезли",
        "ok",
      );
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setNotFitBusy((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleSaveChanges = async () => {
    if (!rows.length)
      return toast("В заказе должен быть хотя бы один товар", "err");

    const initHeader = initialHeaderRef.current;
    const headerChanged =
      market !== initHeader.market ||
      client !== initHeader.client ||
      orderDate !== initHeader.orderDate ||
      deliveryDate !== initHeader.deliveryDate ||
      status !== initHeader.status;

    // Заказ хранится по одной строке на товар — раньше при любом
    // сохранении отправлялся отдельный запрос на КАЖДУЮ строку заказа,
    // даже если её никто не трогал. Теперь: шапка (рынок/клиент/даты/
    // статус) уходит ОДНИМ запросом сразу на весь заказ, а по товарам —
    // только те строки, которые реально изменили (новые/удалённые уже
    // обрабатываются сразу при добавлении/удалении, не здесь).
    const changedRows = rows.filter((row) => {
      const isNew = !row.id || String(row.id).startsWith("NEW_");
      if (isNew) return true;
      const before = initialRowsByIdRef.current.get(String(row.id));
      if (!before) return true;
      return (
        before.product !== row.product ||
        before.quantity !== row.quantity ||
        before.comment !== (row.comment || "") ||
        before.oldBox !== !!row.oldBox ||
        before.oldBoxColor !== (row.oldBoxColor || "") ||
        (before.price || "") !== String(row.price || "")
      );
    });

    if (!headerChanged && !changedRows.length) {
      toast("Изменений нет", "ok");
      onClose();
      return;
    }

    try {
      setBusy(true);

      // Всё одним запросом: шапка + изменённые + новые строки.
      const updates = [];
      const adds = [];
      for (const row of changedRows) {
        const qty = Number(row.quantity) || 0;
        const before = initialRowsByIdRef.current.get(String(row.id));
        const item = {
          product: row.product,
          quantity: qty,
          paidQuantity: qty,
          giftQty: 0,
          finalQuantity: qty,
          comment: row.comment || "",
          oldBox: !!row.oldBox,
          oldBoxColor: row.oldBoxColor || "",
        };
        // Цену шлём, только если её меняли руками (или строка новая)
        const priceNum = Number(row.price) || 0;
        const priceTouched =
          !before || (before.price || "") !== String(row.price || "");
        if (priceNum > 0 && priceTouched) item.price = priceNum;
        if (isNewRow(row))
          adds.push({
            orderDate,
            client,
            market,
            deliveryDate,
            status,
            items: [item],
          });
        else updates.push({ rowId: row.id, items: [item] });
      }
      await saveOrderBatch({
        orderId: group.oid,
        header: headerChanged
          ? { orderDate, deliveryDate, client, market, status }
          : null,
        updates,
        adds,
      });

      await refresh(AFFECTS.order);
      toast("Изменения сохранены", "ok");
      onClose();
    } catch (e) {
      // Apps Script иногда отвечает ошибкой (напр. 404) уже ПОСЛЕ того,
      // как запрос на сервере отработал — рвётся только доставка ответа,
      // не само сохранение. Подтягиваем данные и здесь, чтобы сразу было
      // видно, сохранилось ли на самом деле, а не только после
      // самостоятельного обновления страницы.
      try {
        await refresh(AFFECTS.order);
      } catch {
        /* не критично */
      }
      toast("Не удалось сохранить: " + e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStatus = async () => {
    const next = status === "Доставлен" ? "Новый" : "Доставлен";
    try {
      setBusy(true);
      await mutate(
        () => updateStatus(group.oid, next),
        ["orders"],
        (prev) => {
          const list = Array.isArray(prev.orders) ? prev.orders : [];
          return {
            ...prev,
            orders: list.map((r) =>
              r.orderId === group.oid ? { ...r, status: next } : r,
            ),
          };
        },
      );
      setStatus(next);
      toast(`Статус: ${next}`, "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOrder = () =>
    confirm({
      title: "Удалить заказ?",
      text: `Заказ клиента «${group.client}» будет удалён вместе с платежами и возвратами по нему.`,
      danger: true,
      onConfirm: async () => {
        try {
          setBusy(true);
          await mutate(
            () => deleteOrder(group.oid),
            [...AFFECTS.order, "payments", "returns"],
          );
          toast("Заказ удалён", "ok");
          onClose();
        } catch (e) {
          toast(e.message, "err");
        } finally {
          setBusy(false);
        }
      },
    });

  /* ─── оплаты ─── */
  const handleAddPayment = async () => {
    const amount = Number(payAmount);
    if (!amount || amount <= 0) return toast("Введите сумму", "err");
    if (amount > debt + 0.5) return toast("Сумма больше остатка долга", "err");
    try {
      setBusy(true);
      await mutate(
        () =>
          savePayment({
            orderId: group.oid,
            client: group.client,
            market: group.market,
            orderDate,
            amount,
            paymentDate: payDate,
          }),
        AFFECTS.payment,
      );
      setPayAmount("");
      toast("Оплата внесена", "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePayment = async () => {
    const amount = Number(editingPay.amount);
    if (!amount || amount <= 0) return toast("Введите сумму", "err");
    try {
      setBusy(true);
      await mutate(
        () =>
          updatePayment({
            paymentId: editingPay.id,
            amount,
            paymentDate: editingPay.paymentDate,
          }),
        AFFECTS.payment,
      );
      setEditingPay(null);
      toast("Оплата обновлена", "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePayment = (p) =>
    confirm({
      title: "Удалить оплату?",
      text: `${fmtM(p.amount)} — действие необратимо.`,
      danger: true,
      onConfirm: async () => {
        try {
          setBusy(true);
          await mutate(() => deletePayment(p.id), AFFECTS.payment);
          toast("Оплата удалена", "ok");
        } catch (e) {
          toast(e.message, "err");
        } finally {
          setBusy(false);
        }
      },
    });

  /* ─── возврат ─── */
  const handleReturn = async () => {
    if (!retProduct) return toast("Выберите товар", "err");
    const qty = Number(retQty);
    if (!qty || qty <= 0) return toast("Укажите количество", "err");

    const bought = Number(clientBought[retProduct] || 0);
    const already = returnedByProduct[retProduct] || 0;
    if (qty > bought - already)
      return toast(
        `Можно вернуть не более ${Math.max(0, bought - already)} шт`,
        "err",
      );

    try {
      setBusy(true);
      const price = priceFor(retProduct);
      await mutate(
        () =>
          saveReturn({
            orderId: group.oid,
            orderDate,
            client: group.client,
            market: group.market,
            product: retProduct,
            quantity: qty,
            price,
          }),
        AFFECTS.return,
      );
      setRetProduct("");
      setRetQty("1");
      toast("Возврат оформлен", "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setBusy(false);
    }
  };

  const sectionTitle = (t) => (
    <div
      style={{
        fontSize: 11,
        textTransform: "uppercase",
        letterSpacing: ".06em",
        color: "var(--muted)",
        margin: "18px 0 8px",
      }}
    >
      {t}
    </div>
  );

  return (
    <Modal
      open
      onClose={() => !busy && onClose()}
      width={860}
      title={`Заказ № ${String(group.oid).slice(-8)} · ${group.client}`}
      subtitle={`${group.market} · создан ${group.orderDate || "—"}`}
      footer={
        <>
          <Btn
            variant="danger"
            onClick={handleDeleteOrder}
            disabled={busy}
            style={{ marginRight: "auto" }}
          >
            🗑 Удалить заказ
          </Btn>
          <Btn
            variant="ghost"
            onClick={() =>
              printInvoice({
                order: {
                  ...group,
                  market,
                  client,
                  deliveryDate,
                  orderDate,
                  status,
                },
                // В накладную идёт фактически доступное количество — то,
                // чего не хватает, вычитаем, чтобы сумма к оплате не
                // включала товар, которого реально нет.
                rows: rows.map((r) => ({
                  ...r,
                  quantity: String(
                    Math.max(
                      0,
                      (Number(r.quantity) || 0) -
                        missingQtyFor(r) -
                        notFitQtyFor(r),
                    ),
                  ),
                })),
                priceOfRow: (r) => priceForRow(r),
              })
            }
          >
            🖨 Накладная
          </Btn>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>
            Закрыть
          </Btn>
          <Btn variant="primary" onClick={handleSaveChanges} loading={busy}>
            Сохранить
          </Btn>
        </>
      }
    >
      {/* Финансы */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))",
          gap: 8,
          marginBottom: 6,
        }}
      >
        {[
          ["Сумма чека", fmtM(netSum), "var(--accent)"],
          ["Оплачено", fmtM(paidAmount), "var(--green)"],
          ["Возвраты", fmtM(returnedAmount), "var(--yellow)"],
          ...(stockOutDeduction > 0
            ? [["Недостача", fmtM(stockOutDeduction), "var(--red)"]]
            : []),
          ...(notFitDeduction > 0
            ? [["Не поместилось", fmtM(notFitDeduction), "var(--purple)"]]
            : []),
          ["Остаток", fmtM(debt), debt > 0 ? "var(--red)" : "var(--green)"],
        ].map(([l, v, c]) => (
          <div
            key={l}
            style={{
              background: "var(--s2)",
              border: "1px solid var(--b1)",
              borderRadius: 9,
              padding: "9px 11px",
            }}
          >
            <div
              style={{
                fontSize: 10.5,
                color: "var(--muted)",
                textTransform: "uppercase",
              }}
            >
              {l}
            </div>
            <div
              style={{
                fontFamily: "JetBrains Mono, monospace",
                fontSize: 14,
                color: c,
                fontWeight: 600,
              }}
            >
              {v}
            </div>
          </div>
        ))}
      </div>

      {/* Шапка заказа */}
      {sectionTitle("Информация о заказе")}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))",
          gap: 10,
        }}
      >
        <Field label="Рынок">
          <SelectField
            value={market}
            onChange={(v) => {
              setMarket(v);
              const first = clients.find((c) => c.market === v);
              setClient(first?.name || "");
            }}
            options={markets}
            placeholder="—"
          />
        </Field>
        <Field label="Клиент">
          <SelectField
            value={client}
            onChange={setClient}
            options={marketClients}
            placeholder="—"
          />
        </Field>
        <Field label="Дата заявки">
          <DateField value={orderDate} onChange={setOrderDate} />
        </Field>
        <Field label="Дата доставки">
          <DateField value={deliveryDate} onChange={setDeliveryDate} />
        </Field>
        <Field label="Статус">
          <Btn
            variant={status === "Доставлен" ? "green" : "warn"}
            onClick={handleToggleStatus}
            disabled={busy}
            style={{ width: "100%", justifyContent: "center" }}
          >
            {status === "Доставлен" ? "✅ Доставлен" : "🚚 Новый"}
          </Btn>
        </Field>
      </div>

      {/* Состав */}
      {sectionTitle("Товары в заказе")}
      <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
        <SelectField
          value={addProduct}
          onChange={setAddProduct}
          options={sortedProducts.map((p) => p.product)}
          placeholder="— добавить товар —"
        />
        <Btn variant="green" onClick={handleAddProduct} disabled={!addProduct}>
          + Добавить
        </Btn>
      </div>

      {selected.size > 0 && (
        <div
          style={{
            display: "flex",
            gap: 8,
            alignItems: "center",
            marginBottom: 8,
          }}
        >
          <Btn variant="danger" onClick={handleDeleteSelected} disabled={busy}>
            🗑 Удалить выбранные ({selected.size})
          </Btn>
          <Btn variant="ghost" onClick={() => setSelected(new Set())}>
            Снять выбор
          </Btn>
        </div>
      )}

      {rows.map((r, i) => {
        const qty = Number(r.quantity) || 0;
        const catalogRow = priceRowOf(r.product);
        const canSplit = canColorSplit(catalogRow);
        const canOldBox = Number(catalogRow?.ownBoxPrice || 0) > 0 || canSplit;
        const price = priceForRow(r);
        const missingQty = missingQtyFor(r);
        const notFitQty = notFitQtyFor(r);
        const isOut = missingQty > 0;
        const isNotFit = notFitQty > 0;
        const isFullyOut = isOut && missingQty >= qty;
        const availableQty = Math.max(0, qty - missingQty - notFitQty);
        const rowBorderColor = isOut
          ? "rgba(248,81,73,0.4)"
          : isNotFit
            ? "rgba(163,113,247,0.4)"
            : "var(--b1)";
        const rowBg = isOut
          ? "rgba(248,81,73,.06)"
          : isNotFit
            ? "rgba(163,113,247,.06)"
            : "var(--s2)";
        return (
          <div
            key={r.id || r.product}
            style={{
              border: `1px solid ${rowBorderColor}`,
              background: rowBg,
              borderRadius: 10,
              padding: "10px 12px",
              marginBottom: 8,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
              }}
            >
              <input
                type="checkbox"
                checked={selected.has(rowKey(r))}
                onChange={() => toggleSel(r)}
                style={{
                  width: 18,
                  height: 18,
                  cursor: "pointer",
                  flexShrink: 0,
                }}
                title="Выбрать для удаления"
              />
              <ProductThumb src={catalogRow?.image} size={32} />
              <div style={{ flex: 1, minWidth: 140 }}>
                <div
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    textDecoration: isFullyOut ? "line-through" : "none",
                  }}
                >
                  {r.product}
                </div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  {price} сом / шт
                  {r.oldBox &&
                    canSplit &&
                    Number(catalogRow?.weight || 0) > 0 && (
                      <span style={{ color: "var(--muted)" }}>
                        {" "}
                        ({Math.round(price / Number(catalogRow.weight))} сом/кг)
                      </span>
                    )}
                  {r.oldBox && canOldBox && (
                    <span style={{ color: "#d29922", marginLeft: 6 }}>
                      📦 старая коробка
                      {canSplit &&
                        r.oldBoxColor &&
                        (r.oldBoxColor === "white" ? " · белый" : " · тёмный")}
                    </span>
                  )}
                  {returnedInOrder[String(r.product || "").trim()] > 0 && (
                    <span style={{ color: "var(--yellow)", marginLeft: 6 }}>
                      ↩ возвращено{" "}
                      {returnedInOrder[String(r.product || "").trim()]}
                    </span>
                  )}
                  {!(r.oldBox && canSplit) && r.oldBoxColor === "dark" && (
                    <span style={{ color: "#d29922", marginLeft: 6 }}>
                      🍫 тёмные
                    </span>
                  )}
                </div>
                {isOut && (
                  <div
                    style={{
                      marginTop: 4,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "2px 7px",
                        borderRadius: 20,
                        fontSize: 10.5,
                        fontWeight: 700,
                        background: "rgba(248,81,73,.14)",
                        color: "var(--red)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {isFullyOut
                        ? "🚫 нет в наличии"
                        : `🚫 не хватает: ${missingQty}`}
                    </span>
                    <QtyQuickEditor
                      qty={missingQty}
                      busy={stockOutBusy.has(`${group.oid}::${r.product}`)}
                      onSave={(n) => handleSetStockOut(r.product, n)}
                      clearLabel="✕ уже есть"
                    />
                  </div>
                )}
                {isNotFit && (
                  <div
                    style={{
                      marginTop: 4,
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 4,
                        padding: "2px 7px",
                        borderRadius: 20,
                        fontSize: 10.5,
                        fontWeight: 700,
                        background: "rgba(163,113,247,.14)",
                        color: "var(--purple)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      📦 не поместилось: {notFitQty}
                    </span>
                    <QtyQuickEditor
                      qty={notFitQty}
                      busy={notFitBusy.has(`${group.oid}::${r.product}`)}
                      onSave={(n) => handleSetNotFit(r.product, n)}
                      clearLabel="✕ увезли"
                    />
                  </div>
                )}
              </div>

              {canOldBox && (
                <button
                  onClick={() =>
                    setRow(i, {
                      oldBox: !r.oldBox,
                      oldBoxColor:
                        !r.oldBox && canSplit
                          ? r.oldBoxColor || "white"
                          : r.oldBox && r.oldBoxColor === "white"
                            ? ""
                            : r.oldBoxColor,
                    })
                  }
                  title={
                    canSplit
                      ? "Клиент забирает в своей таре — указать белый или тёмный"
                      : `Клиент забирает в своей таре — цена ${catalogRow.ownBoxPrice} сом вместо ${catalogRow.price} сом`
                  }
                  style={{
                    background: r.oldBox
                      ? "rgba(210,153,34,0.15)"
                      : "var(--s1)",
                    border: `1px solid ${r.oldBox ? "#d29922" : "var(--b1)"}`,
                    borderRadius: 7,
                    padding: "5px 8px",
                    color: r.oldBox ? "#d29922" : "var(--muted)",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  📦 своя тара
                </button>
              )}

              {Number(catalogRow?.priceDark || 0) > 0 &&
                !(r.oldBox && canSplit) && (
                  <button
                    onClick={() =>
                      setRow(i, {
                        oldBoxColor: r.oldBoxColor === "dark" ? "" : "dark",
                      })
                    }
                    title={`Тёмное печенье: ${catalogRow.priceDark} сом вместо ${catalogRow.price} сом`}
                    style={{
                      background:
                        r.oldBoxColor === "dark"
                          ? "rgba(210,153,34,0.15)"
                          : "var(--s1)",
                      border: `1px solid ${r.oldBoxColor === "dark" ? "#d29922" : "var(--b1)"}`,
                      borderRadius: 7,
                      padding: "5px 8px",
                      color:
                        r.oldBoxColor === "dark" ? "#d29922" : "var(--muted)",
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    🍫 Тёмные
                  </button>
                )}

              {canSplit && r.oldBox && (
                <div style={{ display: "flex", gap: 4 }}>
                  {[
                    ["white", "обычный"],
                    ["dark", "тёмный"],
                  ].map(([val, label]) => (
                    <button
                      key={val}
                      onClick={() => setRow(i, { oldBoxColor: val })}
                      style={{
                        background:
                          r.oldBoxColor === val
                            ? "rgba(210,153,34,0.2)"
                            : "var(--s1)",
                        border: `1px solid ${r.oldBoxColor === val ? "#d29922" : "var(--b1)"}`,
                        borderRadius: 7,
                        padding: "5px 8px",
                        color:
                          r.oldBoxColor === val ? "#d29922" : "var(--muted)",
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <label style={lblWrap}>
                <span style={lblCap}>Цена, с</span>
                <input
                  value={r.price || ""}
                  placeholder={String(price)}
                  inputMode="decimal"
                  title="Цена за шт (можно изменить)"
                  onChange={(e) =>
                    setRow(i, {
                      price: e.target.value
                        .replace(/[^\d.,]/g, "")
                        .replace(",", "."),
                    })
                  }
                  style={{
                    width: 70,
                    textAlign: "center",
                    background: "var(--s1)",
                    border: "1px solid var(--b1)",
                    borderRadius: 8,
                    color: "var(--text)",
                    padding: "6px 4px",
                    fontFamily: "JetBrains Mono, monospace",
                    outline: "none",
                  }}
                />
              </label>
              <label style={lblWrap}>
                <span style={lblCap}>Кол-во, шт</span>
                <input
                  value={r.quantity}
                  onChange={(e) =>
                    setRow(i, { quantity: e.target.value.replace(/\D/g, "") })
                  }
                  style={{
                    width: 70,
                    textAlign: "center",
                    background: "var(--s1)",
                    border: "1px solid var(--b1)",
                    borderRadius: 8,
                    color: "var(--text)",
                    padding: "6px 4px",
                    fontFamily: "JetBrains Mono, monospace",
                    outline: "none",
                  }}
                />
              </label>

              <div
                style={{
                  fontFamily: "JetBrains Mono, monospace",
                  fontSize: 13,
                  minWidth: 90,
                  textAlign: "right",
                }}
              >
                {isOut || isNotFit ? (
                  <span
                    style={{
                      display: "inline-flex",
                      flexDirection: "column",
                      alignItems: "flex-end",
                      lineHeight: 1.3,
                    }}
                  >
                    <span
                      style={{ color: isOut ? "var(--red)" : "var(--purple)" }}
                    >
                      {fmtM(availableQty * price)}
                    </span>
                    <span
                      style={{
                        fontSize: 11,
                        color: "var(--muted)",
                        textDecoration: "line-through",
                      }}
                    >
                      {fmtM(qty * price)}
                    </span>
                  </span>
                ) : (
                  fmtM(qty * price)
                )}
              </div>

              {!isOut && (
                <IconBtn
                  title="Отметить «нет в наличии / не хватает»"
                  color="var(--red)"
                  onClick={() => handleSetStockOut(r.product, qty)}
                >
                  🚫
                </IconBtn>
              )}
              {!isNotFit && (
                <IconBtn
                  title="Отметить «не поместилось» (есть, но не увезли)"
                  color="var(--purple)"
                  onClick={() => handleSetNotFit(r.product, qty)}
                >
                  📦
                </IconBtn>
              )}
            </div>

            <TextInput
              placeholder="Комментарий к товару..."
              value={r.comment}
              onChange={(e) => setRow(i, { comment: e.target.value })}
              style={{ marginTop: 8, fontSize: 12.5 }}
            />
          </div>
        );
      })}

      {/* Оплаты */}
      {sectionTitle(`Оплаты по заказу (${orderPayments.length})`)}
      {unassignedPaidAmount > 0 && (
        <div
          style={{
            fontSize: 12.5,
            color: "var(--muted)",
            background: "rgba(63,185,80,.07)",
            border: "1px solid rgba(63,185,80,.3)",
            borderRadius: 9,
            padding: "8px 11px",
            marginBottom: 6,
          }}
        >
          + {fmtM(unassignedPaidAmount)} закрыто оплатой, внесённой без привязки
          к заказу (на странице клиента/должников) — она же видна в списке
          "Платежи" клиента, а не здесь.
        </div>
      )}
      {orderPayments.map((p) => (
        <div
          key={p.id}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            background: "rgba(63,185,80,.07)",
            border: "1px solid rgba(63,185,80,.3)",
            borderRadius: 9,
            padding: "8px 11px",
            marginBottom: 6,
          }}
        >
          <span style={{ flex: 1, fontSize: 12.5, color: "var(--muted)" }}>
            📅 {String(p.paymentDate || "").split(" ")[0]}
          </span>
          <span
            style={{
              fontFamily: "JetBrains Mono, monospace",
              color: "var(--green)",
              fontWeight: 600,
            }}
          >
            {fmtM(p.amount)}
          </span>
          <IconBtn
            title="Изменить"
            onClick={() =>
              setEditingPay({
                id: p.id,
                amount: String(p.amount),
                paymentDate: String(p.paymentDate || "").split(" ")[0],
              })
            }
          >
            ✏️
          </IconBtn>
          <IconBtn
            title="Удалить"
            color="var(--red)"
            onClick={() => handleDeletePayment(p)}
          >
            🗑
          </IconBtn>
        </div>
      ))}

      {editingPay ? (
        <div
          style={{
            border: "1px solid var(--accent)",
            borderRadius: 10,
            padding: 12,
            marginBottom: 8,
          }}
        >
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 130 }}>
              <Field label="Дата">
                <DateField
                  value={editingPay.paymentDate}
                  onChange={(v) =>
                    setEditingPay((s) => ({ ...s, paymentDate: v }))
                  }
                />
              </Field>
            </div>
            <div style={{ flex: 1, minWidth: 130 }}>
              <Field label="Сумма">
                <TextInput
                  inputMode="numeric"
                  value={editingPay.amount}
                  onChange={(e) =>
                    setEditingPay((s) => ({ ...s, amount: e.target.value }))
                  }
                />
              </Field>
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Btn variant="primary" onClick={handleUpdatePayment} loading={busy}>
              Сохранить оплату
            </Btn>
            <Btn variant="ghost" onClick={() => setEditingPay(null)}>
              Отмена
            </Btn>
          </div>
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            alignItems: "flex-end",
          }}
        >
          <div style={{ flex: 1, minWidth: 130 }}>
            <Field label="Дата оплаты">
              <DateField value={payDate} onChange={setPayDate} />
            </Field>
          </div>
          <div style={{ flex: 1, minWidth: 130 }}>
            <Field label="Сумма">
              <TextInput
                inputMode="numeric"
                placeholder="0"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </Field>
          </div>
          <Btn
            variant="green"
            onClick={handleAddPayment}
            loading={busy}
            style={{ marginBottom: 12 }}
          >
            💵 Внести оплату
          </Btn>
        </div>
      )}

      {/* Возврат оформляется на странице «Возвраты» — там видны все товары
          клиента из всех его заказов, и возврат сам раскладывается по
          заказам. Здесь только итог. */}
      {overpaid > 0 && (
        <div style={{ fontSize: 12, color: "var(--yellow)", marginBottom: 10 }}>
          Переплата {fmtM(overpaid)} после возврата — засчитана в долг клиента
          по другим заказам.
        </div>
      )}
      <div style={{ fontSize: 12, color: "var(--muted)" }}>
        Возврат товара — на странице «Возвраты».
      </div>
    </Modal>
  );
}
