import { Fragment, useEffect, useMemo, useState } from "react";
import { buildOrderGroups, fmt, filterSearch } from "../utils/index.js";
import {
  KPI,
  Select,
  TR,
  TD,
  TH,
  ProductThumb,
  toDriveDirectUrl,
} from "../components/UI.jsx";
import { Btn } from "../components/Form.jsx";
import { S } from "../utils/styles.js";
import { useData } from "../store/DataContext.jsx";
import { useUI } from "../store/UIContext.jsx";
import { updateStatus, setStockOut, setNotFit } from "../services/api.js";
import SharePdfButton, { esc } from "../components/SharePdfButton.jsx";

/* ── PDF-документы для отправки (склад / водитель / цех) ───────────────── */
const PDF_TD =
  "padding:7px 8px;border-bottom:1px solid #dfe3e8;font-size:13px;vertical-align:top;";
const PDF_TH =
  "padding:7px 8px;background:#f1f3f6;font-size:11px;text-transform:uppercase;color:#59606b;text-align:left;";
const nowStr = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const pdfHead = (title, sub) => `
  <div style="font-family:Arial,Helvetica,sans-serif;color:#1d232b;">
  <div style="border-bottom:2px solid #1d232b;padding-bottom:8px;display:flex;justify-content:space-between;align-items:flex-end;">
    <div style="font-size:21px;font-weight:700;">${esc(title)}</div>
    <div style="font-size:12px;color:#59606b;">${esc(sub)}</div>
  </div>`;

// Производство на день: что и сколько сделать
function buildProductionHtml(date, rows, missingFn, notFitFn) {
  let total = 0;
  const body = rows
    .map((r, i) => {
      const missing = missingFn(r.date, r.product);
      const notFit = notFitFn(r.date, r.product);
      const need = Math.max(0, Number(r.total || 0) - missing - notFit);
      total += need;
      const markets = Object.entries(r.markets || {})
        .map(([m, q]) => `${esc(m)}: <b>${q}</b>`)
        .join("<br>");
      const note =
        missing + notFit > 0
          ? `<div style="font-size:11px;color:#8a6d00;">заказано ${r.total}${missing ? `, не хватает ${missing}` : ""}${notFit ? `, не поместилось ${notFit}` : ""}</div>`
          : "";
      return `<tr>
        <td style="${PDF_TD}color:#59606b;">${i + 1}</td>
        <td style="${PDF_TD}font-weight:700;font-size:14px;">${esc(r.product)}${note}</td>
        <td style="${PDF_TD}text-align:right;font-weight:800;font-size:16px;">${need}</td>
        <td style="${PDF_TD}font-size:12px;">${markets || "—"}</td>
        <td style="${PDF_TD}font-size:12px;color:#59606b;">${esc(r.comment || "")}</td></tr>`;
    })
    .join("");
  return (
    pdfHead(`Производство · ${date}`, `Сформировано ${nowStr()}`) +
    `<table style="width:100%;border-collapse:collapse;margin-top:12px;">
      <tr><th style="${PDF_TH}">№</th><th style="${PDF_TH}">Товар</th>
      <th style="${PDF_TH};text-align:right;">Сделать, шт</th>
      <th style="${PDF_TH}">По рынкам</th><th style="${PDF_TH}">Комментарий</th></tr>
      ${body}
      <tr><td style="${PDF_TD}" colspan="2"><b>Всего</b></td>
      <td style="${PDF_TD}text-align:right;font-weight:800;font-size:16px;">${total}</td>
      <td style="${PDF_TD}" colspan="2"></td></tr>
    </table></div>`
  );
}

// Развозка на день. kind: "driver" (по клиентам, адреса) | "warehouse" (сводка + сборка)
function buildDeliveryHtml(
  date,
  groups,
  stockOutMap,
  notFitMap,
  phoneByClient,
  kind,
) {
  const sorted = [...groups].sort(
    (a, b) =>
      String(a.market).localeCompare(String(b.market), "ru") ||
      String(a.client).localeCompare(String(b.client), "ru"),
  );
  const lines = (g) => {
    const items = [];
    const skipped = [];
    (g.rows || []).forEach((r) => {
      const qty = Number(r.paidQuantity ?? r.quantity ?? 0);
      const key = `${g.oid}::${r.product}`;
      const missing = Math.min(qty, Number(stockOutMap.get(key) || 0));
      const notFit = Math.min(
        Math.max(0, qty - missing),
        Number(notFitMap?.get(key) || 0),
      );
      const q = Math.max(0, qty - missing - notFit);
      const tag = r.oldBox
        ? `своя тара${r.oldBoxColor === "dark" ? ", тёмные" : r.oldBoxColor === "white" ? ", обычные" : ""}`
        : r.oldBoxColor === "dark"
          ? "тёмные"
          : "";
      if (q > 0)
        items.push({
          product: r.product,
          qty: q,
          tag,
          comment: r.comment || "",
        });
      if (missing + notFit > 0)
        skipped.push({ product: r.product, n: missing + notFit });
    });
    return { items, skipped };
  };

  const block = (g, withAddress) => {
    const { items, skipped } = lines(g);
    if (!items.length && !skipped.length) return "";
    const boxes = items.reduce((s, i) => s + i.qty, 0);
    const phone =
      phoneByClient[
        String(g.client || "")
          .trim()
          .toLowerCase()
      ] || "";
    const done = g.status === "Доставлен";
    return `<div class="keep" style="border:1.5px solid #1d232b;border-radius:8px;padding:10px 12px;margin:12px 3px 0 1px;${done ? "opacity:.6;" : ""}">
      <div style="display:flex;justify-content:space-between;gap:10px;">
        <div style="font-size:16px;font-weight:800;">☐ ${esc(g.client)}${done ? " · ✔ доставлен" : ""}</div>
        <div style="font-size:12px;color:#59606b;white-space:nowrap;">${esc(g.market)}</div>
      </div>
      ${withAddress ? `<div style="font-size:13px;margin-top:3px;">📍 ${esc(g.address || "адрес не указан")}${phone ? ` · 📞 ${esc(phone)}` : ""}</div>` : ""}
      <table style="width:100%;border-collapse:collapse;margin-top:8px;">
        ${items
          .map(
            (
              i,
            ) => `<tr><td style="${PDF_TD}">${esc(i.product)}${i.tag ? ` <span style="font-size:11px;color:#8a6d00;">(${esc(i.tag)})</span>` : ""}${i.comment ? `<div style="font-size:11px;color:#59606b;">${esc(i.comment)}</div>` : ""}</td>
            <td style="${PDF_TD}text-align:right;font-weight:800;font-size:16px;white-space:nowrap;">${i.qty} шт</td></tr>`,
          )
          .join("")}
        <tr><td style="${PDF_TD}border-bottom:none;"><b>Всего коробок</b></td>
        <td style="${PDF_TD}border-bottom:none;text-align:right;font-weight:800;">${boxes}</td></tr>
      </table>
      ${skipped.length ? `<div style="font-size:11.5px;color:#cf222e;margin-top:4px;">Не везти: ${skipped.map((x) => `${esc(x.product)} — ${x.n}`).join(", ")}</div>` : ""}
    </div>`;
  };

  if (kind === "driver") {
    return (
      pdfHead(`Развозка · ${date}`, `Сформировано ${nowStr()}`) +
      `<div style="font-size:12px;color:#59606b;margin-top:6px;">Заказов: ${sorted.length}</div>` +
      sorted.map((g) => block(g, true)).join("") +
      "</div>"
    );
  }

  // склад: общая сводка по товарам + что собрать для каждого клиента
  const totals = {};
  sorted.forEach((g) =>
    lines(g).items.forEach((i) => {
      const k = i.product + (i.tag ? ` (${i.tag})` : "");
      totals[k] = (totals[k] || 0) + i.qty;
    }),
  );
  const totalBoxes = Object.values(totals).reduce((s, n) => s + n, 0);
  return (
    pdfHead(`Склад · отгрузка ${date}`, `Сформировано ${nowStr()}`) +
    `<div style="font-size:12px;color:#59606b;margin-top:6px;">Всего отгрузить</div>
    <table style="width:100%;border-collapse:collapse;margin-top:4px;">
      ${Object.entries(totals)
        .sort((a, b) => a[0].localeCompare(b[0], "ru"))
        .map(
          ([k, n]) => `<tr><td style="${PDF_TD}">☐ ${esc(k)}</td>
          <td style="${PDF_TD}text-align:right;font-weight:800;font-size:16px;">${n} шт</td></tr>`,
        )
        .join("")}
      <tr><td style="${PDF_TD}"><b>Итого</b></td><td style="${PDF_TD}text-align:right;font-weight:800;">${totalBoxes} шт</td></tr>
    </table>
    <div style="font-size:12px;color:#59606b;margin-top:16px;">Собрать по клиентам</div>` +
    sorted.map((g) => block(g, false)).join("") +
    "</div>"
  );
}

// Картинка товара по названию — без учёта регистра и лишних пробелов
// (в заказе "Чай " и в каталоге "чай" — один и тот же товар).
const imgKey = (s) =>
  String(s || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
function imgOf(map, product) {
  if (map[product]) return map[product];
  if (!map.__norm) {
    Object.defineProperty(map, "__norm", {
      value: Object.fromEntries(
        Object.entries(map).map(([k, v]) => [imgKey(k), v]),
      ),
      enumerable: false,
    });
  }
  return map.__norm[imgKey(product)] || "";
}

const norm = (s) =>
  String(s || "")
    .trim()
    .toLowerCase();

// Недоставленные заказы за прошлые дни (дата доставки раньше сегодня).
function overdueOf(groups) {
  const t = new Date();
  t.setHours(0, 0, 0, 0);
  return groups.filter(
    (g) =>
      g.deliveryDate &&
      g.status !== "Доставлен" &&
      parseDateStr(String(g.deliveryDate).split(" ")[0]) < t,
  );
}

function parseDateStr(date) {
  const p = String(date || "").split(".");
  if (p.length === 3) return new Date(`${p[2]}-${p[1]}-${p[0]}`);
  return new Date(0);
}

function sortByDateDesc(a, b) {
  return parseDateStr(b.date) - parseDateStr(a.date);
}

// Цветовая метка даты доставки:
// прошла — зелёный (выполнено), сегодня — красный (срочно), впереди — синий.
function getDateStatus(dateStr) {
  const d = parseDateStr(dateStr);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);

  if (d.getTime() < today.getTime()) {
    return {
      label: "Выполнено",
      color: "var(--green, #3fb950)",
      bg: "rgba(63,185,80,.12)",
    };
  }
  if (d.getTime() === today.getTime()) {
    return {
      label: "Сегодня",
      color: "var(--red, #f85149)",
      bg: "rgba(248,81,73,.12)",
    };
  }
  return {
    label: "Ожидается",
    color: "var(--accent)",
    bg: "rgba(88,166,255,.12)",
  };
}

function MarketChips({ markets, big }) {
  const entries = Object.entries(markets || {});
  if (entries.length === 0) {
    return <span style={{ color: "var(--muted)", fontSize: 12 }}>—</span>;
  }
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
      {entries.map(([market, qty]) => (
        <span
          key={market}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: big ? "4px 11px" : "2px 8px",
            borderRadius: 20,
            fontSize: big ? 13 : 11,
            background: "rgba(88,166,255,.12)",
            color: "var(--accent)",
            whiteSpace: "nowrap",
          }}
        >
          {market}: <b>{qty}</b>
        </span>
      ))}
    </div>
  );
}

// Значок "не хватает N шт" — используется и в производстве, и в развозке,
// чтобы было видно везде, где этот товар заказан на эту дату.
function StockOutBadge({ qty, small }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: small ? "2px 7px" : "3px 9px",
        borderRadius: 20,
        fontSize: small ? 10.5 : 11.5,
        fontWeight: 700,
        background: "rgba(248,81,73,.14)",
        color: "var(--red)",
        whiteSpace: "nowrap",
      }}
    >
      🚫 Не хватает: {fmt(qty)}
    </span>
  );
}

// Тот же значок, но для "не поместилось" (товар был в наличии, но не
// увезли — не хватило места в развозке) — отдельная от "не хватает"
// отметка, свой цвет, чтобы не путать причину.
function NotFitBadge({ qty, small }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: small ? "2px 7px" : "3px 9px",
        borderRadius: 20,
        fontSize: small ? 10.5 : 11.5,
        fontWeight: 700,
        background: "rgba(163,113,247,.14)",
        color: "var(--purple)",
        whiteSpace: "nowrap",
      }}
    >
      📦 Не поместилось: {fmt(qty)}
    </span>
  );
}

// Общее количество за вычетом недостачи и "не поместилось" — чтобы сразу
// было видно, сколько реально есть/увезли, без путаницы с изначальным
// "всего заказано".
function TotalWithMissing({ total, missingQty, notFitQty = 0, big }) {
  const fs = big ? 22 : 14;
  const deducted = (missingQty || 0) + (notFitQty || 0);
  if (!deducted) {
    return (
      <span
        style={{
          fontFamily: "JetBrains Mono,monospace",
          fontSize: fs,
          fontWeight: 800,
          color: "var(--accent)",
        }}
      >
        {fmt(total)}
      </span>
    );
  }
  const available = Math.max(0, Number(total || 0) - deducted);
  const color = missingQty > 0 ? "var(--red)" : "var(--purple)";
  return (
    <span
      style={{
        display: "inline-flex",
        flexDirection: "column",
        lineHeight: 1.35,
      }}
    >
      <span style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
        <span
          style={{
            fontFamily: "JetBrains Mono,monospace",
            fontSize: fs,
            fontWeight: 800,
            color,
          }}
        >
          {fmt(available)}
        </span>
        <span
          style={{
            fontSize: 11,
            color: "var(--muted)",
            textDecoration: "line-through",
          }}
        >
          {fmt(total)}
        </span>
      </span>
      {missingQty > 0 && (
        <span style={{ fontSize: 10.5, color: "var(--red)" }}>
          −{fmt(missingQty)} нет в наличии
        </span>
      )}
      {notFitQty > 0 && (
        <span style={{ fontSize: 10.5, color: "var(--purple)" }}>
          −{fmt(notFitQty)} не поместилось
        </span>
      )}
    </span>
  );
}

// Компактный ввод недостачи прямо в строке заказа (в Развозке) — без
// лишних кликов. Привязан к КОНКРЕТНОМУ заказу (orderId), а не к дате —
// иначе отметка у одного клиента задевала бы заказы других клиентов с тем
// же товаром на ту же дату доставки.
function StockOutEditor({ orderId, product, missingQty, busy, onSave, big }) {
  const [val, setVal] = useState(String(missingQty || ""));
  useEffect(() => setVal(String(missingQty || "")), [missingQty]);

  const save = () => {
    const n = Math.max(0, parseInt(val, 10) || 0);
    onSave(orderId, product, n);
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <input
        type="number"
        min="0"
        inputMode="numeric"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder="0"
        style={{
          width: big ? 76 : 56,
          textAlign: "center",
          background: "var(--s1)",
          border: "1px solid var(--b1)",
          borderRadius: big ? 10 : 7,
          color: "var(--text)",
          padding: big ? "11px 4px" : "5px 4px",
          fontFamily: "JetBrains Mono, monospace",
          fontSize: big ? 17 : 13,
        }}
      />
      <Btn
        size={big ? undefined : "sm"}
        variant={missingQty > 0 ? "danger" : "ghost"}
        loading={busy}
        onClick={save}
      >
        {missingQty > 0 ? "🚫 Обновить" : "🚫 Не хватает"}
      </Btn>
    </div>
  );
}

// То же самое, но для отметки "не поместилось" — отдельный ключ в сторе
// ("notFits"), независимый от "не хватает", чтобы не портить его логику.
// Тоже привязан к конкретному заказу (orderId).
function NotFitEditor({ orderId, product, notFitQty, busy, onSave, big }) {
  const [val, setVal] = useState(String(notFitQty || ""));
  useEffect(() => setVal(String(notFitQty || "")), [notFitQty]);

  const save = () => {
    const n = Math.max(0, parseInt(val, 10) || 0);
    onSave(orderId, product, n);
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <input
        type="number"
        min="0"
        inputMode="numeric"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder="0"
        style={{
          width: big ? 76 : 56,
          textAlign: "center",
          background: "var(--s1)",
          border: "1px solid var(--b1)",
          borderRadius: big ? 10 : 7,
          color: "var(--text)",
          padding: big ? "11px 4px" : "5px 4px",
          fontFamily: "JetBrains Mono, monospace",
          fontSize: big ? 17 : 13,
        }}
      />
      <Btn
        size={big ? undefined : "sm"}
        variant={notFitQty > 0 ? "purple" : "ghost"}
        loading={busy}
        onClick={save}
      >
        {notFitQty > 0 ? "📦 Обновить" : "📦 Не поместилось"}
      </Btn>
    </div>
  );
}

// Кто и сколько заказал этот товар на эту дату доставки —
// раскрывающаяся расшифровка строки производства. Группируем ПО ЗАКАЗУ
// (orderId), а не просто по имени клиента — так отметка "не хватает"/"не
// поместилось" однозначно ложится на конкретный заказ, даже если у одного
// клиента в этот день вдруг два заказа с этим товаром. Отмечать можно
// прямо здесь, по каждому заказу (клиенту) — так же, как и в 🚚 Развозке.
function ClientBreakdown({
  rows,
  product,
  color = "#58a6ff",
  stockOutMap,
  notFitMap,
  onSetStockOut,
  stockOutBusy,
  onSetNotFit,
  notFitBusy,
}) {
  const byOrder = useMemo(() => {
    const m = {};
    rows.forEach((r) => {
      const oid = r.orderId;
      if (!oid) return;
      if (!m[oid])
        m[oid] = {
          orderId: oid,
          client: r.client || "—",
          market: r.market || "",
          qty: 0,
        };
      m[oid].qty += Number(r.paidQuantity ?? r.quantity ?? 0);
    });
    return Object.values(m).sort((a, b) => b.qty - a.qty);
  }, [rows]);

  if (byOrder.length === 0) {
    return (
      <div
        style={{ padding: "10px 14px", color: "var(--muted)", fontSize: 12.5 }}
      >
        Нет заказов с этим товаром на эту дату.
      </div>
    );
  }

  return (
    <div
      style={{
        padding: "6px 14px 12px",
        background: `${color}0d`,
        borderTop: `1px dashed ${color}59`,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "6px 0 8px",
          marginBottom: 2,
          borderBottom: `1px solid ${color}40`,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 700, color }}>
          🧾 {product}
        </span>
        <span style={{ fontSize: 11, color: "var(--muted)" }}>
          — по каждому заказу (клиенту)
        </span>
      </div>
      {byOrder.map((o) => {
        const markKey = `${o.orderId}::${product}`;
        const missingQty = Number(stockOutMap?.get(markKey) || 0);
        const notFitQty = Number(notFitMap?.get(markKey) || 0);
        return (
          <div
            key={o.orderId}
            style={{
              padding: "8px 0",
              borderBottom: "1px solid var(--b1)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  flex: 1,
                  minWidth: 140,
                  flexWrap: "wrap",
                }}
              >
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 700,
                    color: "var(--text)",
                  }}
                >
                  👤 {o.client}
                </span>
                {o.market && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--accent)",
                      background: "rgba(88,166,255,.12)",
                      border: "1px solid rgba(88,166,255,.3)",
                      borderRadius: 6,
                      padding: "2px 7px",
                    }}
                  >
                    🏪 {o.market}
                  </span>
                )}
              </span>
              {missingQty > 0 && <StockOutBadge qty={missingQty} small />}
              {notFitQty > 0 && <NotFitBadge qty={notFitQty} small />}
              <span
                style={{
                  fontFamily: "JetBrains Mono,monospace",
                  fontWeight: 700,
                  fontSize: 13.5,
                  color: "var(--accent)",
                }}
              >
                {fmt(o.qty)}
              </span>
            </div>
            <div
              style={{
                marginTop: 6,
                padding: "7px 9px",
                background: "rgba(63,185,80,.06)",
                border: "1px dashed rgba(63,185,80,.35)",
                borderRadius: 8,
              }}
            >
              <div
                style={{
                  fontSize: 10.5,
                  color: "var(--green)",
                  marginBottom: 6,
                }}
              >
                ✏️ Отметить по заказу этого клиента:
              </div>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <StockOutEditor
                  orderId={o.orderId}
                  product={product}
                  missingQty={missingQty}
                  busy={stockOutBusy?.has(markKey)}
                  onSave={onSetStockOut}
                />
                <NotFitEditor
                  orderId={o.orderId}
                  product={product}
                  notFitQty={notFitQty}
                  busy={notFitBusy?.has(markKey)}
                  onSave={onSetNotFit}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ProductionView({
  data,
  orders,
  stockOutMap,
  notFitMap,
  search,
  prices,
  isMobile,
  isTablet,
  onSetStockOut,
  stockOutBusy,
  onSetNotFit,
  notFitBusy,
}) {
  const [dateFilter, setDateFilter] = useState("");
  const [expanded, setExpanded] = useState(() => new Set());
  const raw = data || {};
  const compact = isMobile || isTablet;

  const priceMap = useMemo(() => {
    const m = {};
    (Array.isArray(prices) ? prices : []).forEach((p) => {
      if (p.product) m[p.product] = toDriveDirectUrl(p.image || "");
    });
    return m;
  }, [prices]);

  const allItems = useMemo(() => {
    const result = [];
    Object.entries(raw).forEach(([date, products]) => {
      Object.entries(products).forEach(([product, info]) => {
        result.push({
          date,
          product,
          total: info.total,
          comment: info.comment || "",
          markets: info.markets || {},
        });
      });
    });
    return result.sort(sortByDateDesc);
  }, [raw]);

  const dates = [...new Set(allItems.map((x) => x.date))].sort().reverse();

  const filtered = useMemo(() => {
    let r = filterSearch(allItems, ["product", "comment"], search);
    if (dateFilter) r = r.filter((x) => x.date === dateFilter);
    return r;
  }, [allItems, search, dateFilter]);

  const byDate = useMemo(() => {
    const groups = {};
    filtered.forEach((r) => {
      if (!groups[r.date]) groups[r.date] = [];
      groups[r.date].push(r);
    });
    return groups;
  }, [filtered]);

  const orderedDates = Object.keys(byDate).sort(
    (a, b) => parseDateStr(b) - parseDateStr(a),
  );

  // Заказы конкретного товара на конкретную дату — для раскрывающейся расшифровки.
  const ordersByDateProduct = useMemo(() => {
    const m = {};
    (Array.isArray(orders) ? orders : []).forEach((o) => {
      if (!o.deliveryDate || !o.product) return;
      const key = `${o.deliveryDate}::${o.product}`;
      if (!m[key]) m[key] = [];
      m[key].push(o);
    });
    return m;
  }, [orders]);

  // Отметки "не хватает"/"не поместилось" привязаны к КОНКРЕТНОМУ заказу
  // (orderId), а не к дате+товару — отмечать можно и здесь (в разбивке по
  // клиентам/заказам, см. ClientBreakdown), и в 🚚 Развозке. В строке
  // товара (эта функция) просто СУММИРУЕМ все отметки по дате+товару, для
  // общей картины по производству.
  const missingQtyAgg = (date, product) => {
    const key = `${date}::${product}`;
    const seen = new Set();
    let sum = 0;
    (ordersByDateProduct[key] || []).forEach((o) => {
      const oid = o.orderId;
      if (!oid || seen.has(oid)) return;
      seen.add(oid);
      sum += Number(stockOutMap.get(`${oid}::${product}`) || 0);
    });
    return sum;
  };
  const notFitQtyAgg = (date, product) => {
    const key = `${date}::${product}`;
    const seen = new Set();
    let sum = 0;
    (ordersByDateProduct[key] || []).forEach((o) => {
      const oid = o.orderId;
      if (!oid || seen.has(oid)) return;
      seen.add(oid);
      sum += Number(notFitMap?.get(`${oid}::${product}`) || 0);
    });
    return sum;
  };

  const toggleExpand = (key) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // Своя цветовая метка на каждый товар (по кругу) — чтобы соседние
  // строки не сливались, а при нескольких раскрытых списках сразу было
  // видно, какая расшифровка к какому товару относится (цвет полоски
  // слева и у строки, и у её раскрытого списка — одинаковый).
  // Порядок подобран так, чтобы соседние по очереди цвета были подальше
  // друг от друга на цветовом круге (а не просто подряд, как жёлтый и
  // красный) — иначе глазу тяжело отличить два товара рядом.
  const rowColors = [
    "#f85149", // красный
    "#58a6ff", // синий
    "#d29922", // жёлтый
    "#a371f7", // фиолетовый
    "#3fb950", // зелёный
    "#db61a2", // розовый
    "#39c5cf", // бирюзовый
    "#8b949e", // серый
  ];
  const colorForRow = (i) => rowColors[i % rowColors.length];

  return (
    <>
      <div style={S.filters}>
        <Select
          value={dateFilter}
          onChange={setDateFilter}
          options={dates}
          placeholder="Все даты"
        />
      </div>

      {orderedDates.length === 0 ? (
        <div
          style={{
            ...S.card,
            padding: 40,
            textAlign: "center",
            color: "var(--muted)",
          }}
        >
          Нет данных
        </div>
      ) : (
        orderedDates.map((date) => {
          const rows = byDate[date];
          const status = getDateStatus(date);
          const dayOrdered = rows.reduce((s, r) => s + Number(r.total || 0), 0);
          const dayMissing = rows.reduce(
            (s, r) => s + missingQtyAgg(r.date, r.product),
            0,
          );
          const dayNotFit = rows.reduce(
            (s, r) => s + notFitQtyAgg(r.date, r.product),
            0,
          );
          const dayTotal = Math.max(0, dayOrdered - dayMissing - dayNotFit);
          return (
            <div
              key={date}
              style={{
                ...S.card,
                marginBottom: 16,
                borderLeft: `3px solid ${status.color}`,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  padding: isMobile ? "10px 12px" : "12px 18px",
                  borderBottom: "1px solid var(--b1)",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: isMobile ? 13 : 14, fontWeight: 700 }}>
                  📅 {date}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "3px 10px",
                    borderRadius: 20,
                    background: status.bg,
                    color: status.color,
                  }}
                >
                  {status.label}
                </span>
                <span style={{ marginLeft: "auto" }}>
                  <SharePdfButton
                    label="📤 PDF"
                    filename={`Производство ${date}.pdf`}
                    getHtml={() =>
                      buildProductionHtml(
                        date,
                        rows,
                        missingQtyAgg,
                        notFitQtyAgg,
                      )
                    }
                  />
                </span>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  {rows.length} товар(ов) ·{" "}
                  {dayMissing + dayNotFit > 0 ? (
                    <>
                      <b
                        style={{
                          color:
                            dayMissing > 0 ? "var(--red)" : "var(--purple)",
                        }}
                      >
                        {fmt(dayTotal)}
                      </b>{" "}
                      <span style={{ textDecoration: "line-through" }}>
                        {fmt(dayOrdered)}
                      </span>{" "}
                      шт.
                    </>
                  ) : (
                    <>{fmt(dayTotal)} шт.</>
                  )}
                </span>
              </div>

              {isMobile ? (
                // ── Мобильный вид: карточки вместо таблицы ──
                <div>
                  {rows.map((r, i) => {
                    const key = `${r.date}::${r.product}`;
                    const isOpen = expanded.has(key);
                    const missingQty = missingQtyAgg(r.date, r.product);
                    const notFitQty = notFitQtyAgg(r.date, r.product);
                    const color = colorForRow(i);
                    return (
                      <div
                        key={key}
                        style={{
                          borderBottom:
                            i < rows.length - 1
                              ? "1px solid var(--b1)"
                              : "none",
                          borderLeft: `3px solid ${color}`,
                        }}
                      >
                        <div
                          onClick={() => toggleExpand(key)}
                          style={{
                            display: "flex",
                            gap: 10,
                            padding: "12px 14px",
                            cursor: "pointer",
                            background: isOpen ? `${color}14` : "transparent",
                          }}
                        >
                          <ProductThumb
                            src={imgOf(priceMap, r.product)}
                            size={56}
                          />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "flex-start",
                                gap: 8,
                              }}
                            >
                              <b style={{ fontSize: 15.5, lineHeight: 1.25 }}>
                                <span style={{ color }}>
                                  {isOpen ? "🧾▾" : "🧾▸"}
                                </span>{" "}
                                {r.product}
                              </b>
                              <TotalWithMissing
                                big
                                total={r.total}
                                missingQty={missingQty}
                                notFitQty={notFitQty}
                              />
                            </div>
                            <div style={{ marginTop: 8 }}>
                              <MarketChips big markets={r.markets} />
                            </div>
                            {r.comment && (
                              <div
                                style={{
                                  fontSize: 13.5,
                                  color: "var(--muted)",
                                  marginTop: 6,
                                }}
                              >
                                {r.comment}
                              </div>
                            )}
                            {(missingQty > 0 || notFitQty > 0) && (
                              <div
                                style={{
                                  marginTop: 8,
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                  flexWrap: "wrap",
                                }}
                              >
                                {missingQty > 0 && (
                                  <StockOutBadge qty={missingQty} small />
                                )}
                                {notFitQty > 0 && (
                                  <NotFitBadge qty={notFitQty} small />
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                        {isOpen && (
                          <ClientBreakdown
                            rows={ordersByDateProduct[key] || []}
                            product={r.product}
                            color={color}
                            stockOutMap={stockOutMap}
                            notFitMap={notFitMap}
                            onSetStockOut={onSetStockOut}
                            stockOutBusy={stockOutBusy}
                            onSetNotFit={onSetNotFit}
                            notFitBusy={notFitBusy}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                // ── Планшет/десктоп: таблица с горизонтальным скроллом на узких экранах ──
                <div style={{ overflowX: "auto" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      minWidth: compact ? 720 : undefined,
                    }}
                  >
                    <thead>
                      <tr style={{ background: "var(--s2)" }}>
                        <TH>Товар</TH>
                        <TH>Всего произвести</TH>
                        <TH>По рынкам</TH>
                        <TH>Наличие</TH>
                        <TH>Комментарий</TH>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const key = `${r.date}::${r.product}`;
                        const isOpen = expanded.has(key);
                        const missingQty = missingQtyAgg(r.date, r.product);
                        const notFitQty = notFitQtyAgg(r.date, r.product);
                        const color = colorForRow(i);
                        return (
                          <Fragment key={key}>
                            <TR
                              onClick={() => toggleExpand(key)}
                              bgColor={isOpen ? `${color}1a` : undefined}
                            >
                              <TD style={{ borderLeft: `3px solid ${color}` }}>
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 8,
                                  }}
                                >
                                  <span style={{ color, fontSize: 12 }}>
                                    {isOpen ? "🧾▾" : "🧾▸"}
                                  </span>
                                  <ProductThumb
                                    src={imgOf(priceMap, r.product)}
                                    size={30}
                                  />
                                  <b>{r.product}</b>
                                </div>
                              </TD>
                              <TD>
                                <TotalWithMissing
                                  total={r.total}
                                  missingQty={missingQty}
                                  notFitQty={notFitQty}
                                />
                              </TD>
                              <TD>
                                <MarketChips markets={r.markets} />
                              </TD>
                              <TD onClick={(e) => e.stopPropagation()}>
                                <div
                                  style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 6,
                                  }}
                                >
                                  {missingQty > 0 && (
                                    <StockOutBadge qty={missingQty} small />
                                  )}
                                  {notFitQty > 0 && (
                                    <NotFitBadge qty={notFitQty} small />
                                  )}
                                  {missingQty === 0 && notFitQty === 0 && (
                                    <span
                                      style={{
                                        color: "var(--muted)",
                                        fontSize: 11.5,
                                      }}
                                    >
                                      —
                                    </span>
                                  )}
                                </div>
                              </TD>
                              <TD
                                style={{
                                  color: "var(--muted)",
                                  maxWidth: 200,
                                  whiteSpace: "normal",
                                }}
                              >
                                {r.comment || "—"}
                              </TD>
                            </TR>
                            {isOpen && (
                              <tr>
                                <td
                                  colSpan={5}
                                  style={{
                                    background: "var(--s2)",
                                    borderTop: "1px solid var(--b1)",
                                    borderLeft: `3px solid ${color}`,
                                  }}
                                >
                                  <ClientBreakdown
                                    rows={ordersByDateProduct[key] || []}
                                    product={r.product}
                                    color={color}
                                    stockOutMap={stockOutMap}
                                    notFitMap={notFitMap}
                                    onSetStockOut={onSetStockOut}
                                    stockOutBusy={stockOutBusy}
                                    onSetNotFit={onSetNotFit}
                                    notFitBusy={notFitBusy}
                                  />
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })
      )}
    </>
  );
}

function DeliveryView({
  orders,
  clients,
  stockOutMap,
  notFitMap,
  search,
  prices,
  isMobile,
  onToggleStatus,
  statusBusy,
  onSetStockOut,
  stockOutBusy,
  onSetNotFit,
  notFitBusy,
}) {
  const [dateFilter, setDateFilter] = useState("");
  const [marketFilter, setMarketFilter] = useState("");
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  // Какие отметки («не хватает» / «не поместилось») раскрыты — по умолчанию
  // скрыты, чтобы на экране были только товар, количество и цена.
  const [openMarks, setOpenMarks] = useState(() => new Set());
  const toggleMarks = (k) =>
    setOpenMarks((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  const imageByProduct = useMemo(() => {
    const m = {};
    (Array.isArray(prices) ? prices : []).forEach((p) => {
      if (p.product) m[p.product] = p.image || "";
    });
    return m;
  }, [prices]);

  const phoneByClient = useMemo(() => {
    const m = {};
    (Array.isArray(clients) ? clients : []).forEach((c) => {
      if (c.name) m[norm(c.name)] = c.phone || "";
    });
    return m;
  }, [clients]);

  const addressByClient = useMemo(() => {
    const m = {};
    (Array.isArray(clients) ? clients : []).forEach((c) => {
      if (c.name) m[norm(c.name)] = c.address || "";
    });
    return m;
  }, [clients]);

  // Один заказ (orderId) = одна карточка — так статус "доставлен/новый"
  // однозначно относится к конкретному заказу, а не ко всем заказам клиента.
  const allGroups = useMemo(() => {
    const groups = buildOrderGroups(orders || []);
    return groups
      .filter((g) => g.deliveryDate)
      .map((g) => ({
        ...g,
        date: g.deliveryDate,
        address: addressByClient[norm(g.client)] || "",
      }))
      .sort(sortByDateDesc);
  }, [orders, addressByClient]);

  const overdue = useMemo(() => overdueOf(allGroups), [allGroups]);
  const overdueIds = useMemo(
    () => new Set(overdue.map((g) => g.oid)),
    [overdue],
  );
  const overdueByDate = useMemo(() => {
    const m = {};
    overdue.forEach((g) => {
      m[g.date] = (m[g.date] || 0) + 1;
    });
    return m;
  }, [overdue]);

  const dates = [...new Set(allGroups.map((x) => x.date))].sort().reverse();
  const markets = [...new Set(allGroups.map((x) => x.market))]
    .filter(Boolean)
    .sort();

  const filtered = useMemo(() => {
    let r = allGroups;
    const q = String(search || "")
      .trim()
      .toLowerCase();
    if (q) {
      r = r.filter(
        (x) =>
          String(x.client).toLowerCase().includes(q) ||
          String(x.market).toLowerCase().includes(q) ||
          String(x.address).toLowerCase().includes(q) ||
          x.rows.some((it) => String(it.product).toLowerCase().includes(q)),
      );
    }
    if (dateFilter) r = r.filter((x) => x.date === dateFilter);
    if (marketFilter) r = r.filter((x) => x.market === marketFilter);
    if (onlyOverdue) r = r.filter((x) => overdueIds.has(x.oid));
    return r;
  }, [allGroups, search, dateFilter, marketFilter, onlyOverdue, overdueIds]);

  const byDate = useMemo(() => {
    const groups = {};
    filtered.forEach((r) => {
      if (!groups[r.date]) groups[r.date] = [];
      groups[r.date].push(r);
    });
    return groups;
  }, [filtered]);

  const orderedDates = Object.keys(byDate).sort(
    (a, b) => parseDateStr(b) - parseDateStr(a),
  );

  const colorPool = [
    "rgba(88,166,255,.12)",
    "rgba(63,185,80,.12)",
    "rgba(210,153,34,.12)",
    "rgba(248,81,73,.10)",
    "rgba(139,148,158,.12)",
    "rgba(171,75,222,.12)",
  ];
  const marketColors = {};
  markets.forEach((m, i) => {
    marketColors[m] = colorPool[i % colorPool.length];
  });

  return (
    <>
      {overdue.length > 0 && (
        <div
          style={{
            border: "1px solid rgba(248,81,73,.5)",
            background: "rgba(248,81,73,.10)",
            borderRadius: 12,
            padding: "12px 14px",
            marginBottom: 14,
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
            <span
              style={{
                fontSize: 14,
                fontWeight: 800,
                color: "var(--red)",
              }}
            >
              ⚠️ Не доставлено за прошлые дни: {overdue.length}
            </span>
            <Btn
              size="sm"
              variant={onlyOverdue ? "primary" : "ghost"}
              style={{ marginLeft: "auto" }}
              onClick={() => {
                setOnlyOverdue((v) => !v);
                setDateFilter("");
              }}
            >
              {onlyOverdue ? "Показать все" : "Показать только их"}
            </Btn>
          </div>
          <div
            style={{ marginTop: 8, display: "flex", gap: 6, flexWrap: "wrap" }}
          >
            {Object.entries(overdueByDate)
              .sort((a, b) => parseDateStr(a[0]) - parseDateStr(b[0]))
              .map(([d, n]) => (
                <button
                  key={d}
                  onClick={() => {
                    setOnlyOverdue(false);
                    setDateFilter(d);
                  }}
                  style={{
                    background: "rgba(248,81,73,.16)",
                    border: "1px solid rgba(248,81,73,.4)",
                    color: "var(--red)",
                    borderRadius: 20,
                    padding: "3px 10px",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {d} · {n}
                </button>
              ))}
          </div>
        </div>
      )}
      <div style={isMobile ? S.kpiGridMobile : S.kpiGrid}>
        <KPI label="Заказов" value={filtered.length} color="var(--accent)" />
        <KPI
          label="Доставлено"
          value={filtered.filter((r) => r.status === "Доставлен").length}
          color="var(--green)"
        />
      </div>
      <div style={S.filters}>
        <Select
          value={dateFilter}
          onChange={setDateFilter}
          options={dates}
          placeholder="Все даты"
        />
        <Select
          value={marketFilter}
          onChange={setMarketFilter}
          options={markets}
          placeholder="Все рынки"
        />
      </div>

      {orderedDates.length === 0 ? (
        <div
          style={{
            ...S.card,
            padding: 40,
            textAlign: "center",
            color: "var(--muted)",
          }}
        >
          Нет данных
        </div>
      ) : (
        orderedDates.map((date) => {
          const rows = byDate[date];
          return (
            <div key={date} style={{ ...S.card, marginBottom: 16 }}>
              <div
                style={{
                  padding: "12px 18px",
                  borderBottom: "1px solid var(--b1)",
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                }}
              >
                <span style={{ fontSize: 14, fontWeight: 800 }}>📅 {date}</span>
                <span style={{ fontSize: 12, color: "var(--muted)" }}>
                  {rows.length} заказ(ов)
                </span>
                {overdueByDate[date] > 0 && (
                  <span
                    style={{
                      background: "rgba(248,81,73,.16)",
                      color: "var(--red)",
                      borderRadius: 20,
                      padding: "2px 9px",
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  >
                    ⚠️ не доставлено: {overdueByDate[date]}
                  </span>
                )}
                <span
                  style={{
                    marginLeft: "auto",
                    display: "flex",
                    gap: 6,
                    flexWrap: "wrap",
                  }}
                >
                  <SharePdfButton
                    label="📤 Водителю"
                    filename={`Развозка ${date}.pdf`}
                    getHtml={() =>
                      buildDeliveryHtml(
                        date,
                        rows,
                        stockOutMap,
                        notFitMap,
                        phoneByClient,
                        "driver",
                      )
                    }
                  />
                  <SharePdfButton
                    label="📤 Складу"
                    filename={`Склад ${date}.pdf`}
                    getHtml={() =>
                      buildDeliveryHtml(
                        date,
                        rows,
                        stockOutMap,
                        notFitMap,
                        phoneByClient,
                        "warehouse",
                      )
                    }
                  />
                </span>
              </div>
              <div
                style={
                  isMobile
                    ? {
                        padding: 14,
                        display: "flex",
                        flexDirection: "column",
                        gap: 10,
                      }
                    : {
                        // на компьютере — несколько карточек в ряд, а не
                        // одна растянутая на весь экран
                        padding: 14,
                        display: "grid",
                        // 3–4 карточки в ряд: ширина колонки ~24% экрана,
                        // но не уже 240 и не шире 340 пикселей
                        gridTemplateColumns:
                          "repeat(auto-fill, minmax(clamp(240px, 24%, 340px), 1fr))",
                        gap: 12,
                        alignItems: "start",
                      }
                }
              >
                {rows.map((r) => {
                  const delivered = r.status === "Доставлен";
                  const busyStatus = statusBusy.has(r.oid);
                  const orderQty = r.rows.reduce(
                    (s, it) => s + Number(it.paidQuantity ?? it.quantity ?? 0),
                    0,
                  );
                  const orderSum = r.rows.reduce(
                    (s, it) =>
                      s +
                      Number(
                        it.total ??
                          Number(it.paidQuantity ?? it.quantity ?? 0) *
                            Number(it.price || 0),
                      ),
                    0,
                  );
                  return (
                    <div
                      key={r.oid}
                      style={{
                        // зелёная — доставлено, красная — ещё не доставлено
                        background: delivered
                          ? "rgba(63,185,80,.13)"
                          : "rgba(248,81,73,.11)",
                        border: `2px solid ${delivered ? "var(--green)" : "var(--red)"}`,
                        borderRadius: 14,
                        boxShadow: "0 2px 10px rgba(0,0,0,.08)",
                        padding: "12px 12px",
                        opacity: delivered ? 0.85 : 1,
                      }}
                    >
                      {/* Шапка: клиент, адрес, рынок */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "flex-start",
                          gap: 10,
                          marginBottom: 12,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 16,
                              fontWeight: 800,
                              lineHeight: 1.2,
                              wordBreak: "break-word",
                            }}
                          >
                            {r.client}
                          </div>
                          <div
                            style={{
                              fontSize: 12.5,
                              color: "var(--muted)",
                              marginTop: 3,
                            }}
                          >
                            📍 {r.address || "Адрес не указан"}
                          </div>
                        </div>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            padding: "5px 12px",
                            borderRadius: 20,
                            background: "rgba(0,0,0,.18)",
                            whiteSpace: "nowrap",
                          }}
                        >
                          🏪 {r.market || "—"}
                        </span>
                      </div>

                      {/* Товары */}
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        {r.rows.map((it, j) => {
                          const markKey = `${r.oid}::${it.product}`;
                          const missingQty = stockOutMap.get(markKey) || 0;
                          const notFitQty = notFitMap?.get(markKey) || 0;
                          const qty = Number(
                            it.paidQuantity ?? it.quantity ?? 0,
                          );
                          const rowSum = Number(
                            it.total ?? qty * Number(it.price || 0),
                          );
                          const marksOpen = openMarks.has(markKey);
                          const hasMarks = missingQty > 0 || notFitQty > 0;
                          return (
                            <div
                              key={j}
                              style={{
                                background: "rgba(0,0,0,.14)",
                                borderRadius: 12,
                                padding: "10px 12px",
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 12,
                                }}
                              >
                                <ProductThumb
                                  src={imgOf(imageByProduct, it.product)}
                                  size={48}
                                />
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div
                                    style={{
                                      fontSize: 14.5,
                                      fontWeight: 700,
                                      lineHeight: 1.25,
                                    }}
                                  >
                                    {it.product}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 12.5,
                                      color: "var(--muted)",
                                      marginTop: 4,
                                    }}
                                  >
                                    {fmt(it.price)} с × {fmt(qty)} ={" "}
                                    <b style={{ color: "var(--text)" }}>
                                      {fmt(rowSum)} с
                                    </b>
                                  </div>
                                  {it.comment && (
                                    <div
                                      style={{
                                        marginTop: 6,
                                        padding: "5px 9px",
                                        borderRadius: 8,
                                        background: "rgba(210,153,34,.16)",
                                        border:
                                          "1px solid rgba(210,153,34,.45)",
                                        color: "var(--text)",
                                        fontSize: 12.5,
                                        fontWeight: 600,
                                        wordBreak: "break-word",
                                      }}
                                    >
                                      💬 {it.comment}
                                    </div>
                                  )}
                                </div>
                                <div style={{ textAlign: "right" }}>
                                  <div
                                    style={{
                                      fontFamily: "JetBrains Mono,monospace",
                                      fontSize: 20,
                                      fontWeight: 800,
                                      color: "var(--accent)",
                                      lineHeight: 1,
                                    }}
                                  >
                                    {fmt(qty)}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 11.5,
                                      color: "var(--muted)",
                                      marginTop: 2,
                                    }}
                                  >
                                    шт
                                  </div>
                                </div>
                              </div>

                              {hasMarks && (
                                <div
                                  style={{
                                    display: "flex",
                                    gap: 8,
                                    flexWrap: "wrap",
                                    marginTop: 8,
                                  }}
                                >
                                  {missingQty > 0 && (
                                    <StockOutBadge qty={missingQty} />
                                  )}
                                  {notFitQty > 0 && (
                                    <NotFitBadge qty={notFitQty} />
                                  )}
                                </div>
                              )}

                              <button
                                onClick={() => toggleMarks(markKey)}
                                style={{
                                  marginTop: 10,
                                  width: "100%",
                                  padding: "8px 10px",
                                  borderRadius: 10,
                                  border: "1px dashed rgba(210,153,34,.55)",
                                  background: "rgba(210,153,34,.08)",
                                  color: "#d29922",
                                  fontSize: 12.5,
                                  fontWeight: 600,
                                  cursor: "pointer",
                                }}
                              >
                                {marksOpen
                                  ? "▲ Скрыть отметки"
                                  : hasMarks
                                    ? "✏️ Изменить отметки"
                                    : "✏️ Не хватает / не поместилось"}
                              </button>

                              {marksOpen && (
                                <div
                                  style={{
                                    marginTop: 10,
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: 10,
                                  }}
                                >
                                  <StockOutEditor
                                    big
                                    orderId={r.oid}
                                    product={it.product}
                                    missingQty={missingQty}
                                    busy={stockOutBusy?.has(markKey)}
                                    onSave={onSetStockOut}
                                  />
                                  <NotFitEditor
                                    big
                                    orderId={r.oid}
                                    product={it.product}
                                    notFitQty={notFitQty}
                                    busy={notFitBusy?.has(markKey)}
                                    onSave={onSetNotFit}
                                  />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Итого по заказу и статус доставки */}
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "baseline",
                          margin: "14px 2px 10px",
                        }}
                      >
                        <span
                          style={{
                            fontSize: 13,
                            color: "var(--muted)",
                          }}
                        >
                          Итого:{" "}
                          <b style={{ color: "var(--text)" }}>
                            {fmt(orderQty)} шт
                          </b>
                        </span>
                        <span
                          style={{
                            fontSize: 16,
                            fontWeight: 800,
                            fontFamily: "JetBrains Mono,monospace",
                          }}
                        >
                          {fmt(orderSum)} с
                        </span>
                      </div>
                      <button
                        disabled={busyStatus}
                        onClick={() =>
                          onToggleStatus(
                            r.oid,
                            delivered ? "Новый" : "Доставлен",
                          )
                        }
                        style={{
                          width: "100%",
                          padding: "11px 10px",
                          borderRadius: 12,
                          fontSize: 14,
                          fontWeight: 800,
                          cursor: busyStatus ? "default" : "pointer",
                          opacity: busyStatus ? 0.6 : 1,
                          border: `2px solid ${delivered ? "var(--green)" : "#d29922"}`,
                          background: delivered
                            ? "rgba(63,185,80,.16)"
                            : "rgba(210,153,34,.16)",
                          color: delivered ? "var(--green)" : "#d29922",
                        }}
                      >
                        {busyStatus
                          ? "…"
                          : delivered
                            ? "✅ Доставлен (нажми, чтобы вернуть)"
                            : "🚚 Отметить доставленным"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </>
  );
}

// Одна общая страница для Индиры (производство) и водителя (развозка) —
// один код входа, переключение видов кнопками наверху, как в мобильном
// приложении (табы). Здесь же — отметка "нет в наличии" (видна в обоих
// видах) и отметка статуса доставки прямо по заказу.
export function ProductionDeliveryPage({
  data,
  prices,
  search,
  isMobile,
  isTablet,
}) {
  const [view, setView] = useState("production");
  const { data: store, mutate } = useData();
  const { toast } = useUI();
  const orders = Array.isArray(store.orders) ? store.orders : [];
  const clients = Array.isArray(store.clients) ? store.clients : [];

  const overdueCount = useMemo(
    () => overdueOf(buildOrderGroups(orders)).length,
    [orders],
  );

  const [statusBusy, setStatusBusy] = useState(() => new Set());
  const [stockOutBusy, setStockOutBusy] = useState(() => new Set());
  const [notFitBusy, setNotFitBusy] = useState(() => new Set());

  // key "ID заказа::товар" -> сколько не хватает (шт). Привязано к
  // КОНКРЕТНОМУ заказу — иначе если несколько клиентов заказывают один
  // товар на одну дату доставки, система не может понять, у кого именно
  // вычитать недостачу. Отмечается в Развозке (см. DeliveryView ниже), в
  // Производстве эти отметки только суммируются для общей картины.
  const stockOutMap = useMemo(() => {
    const m = new Map();
    (Array.isArray(store.stockOuts) ? store.stockOuts : []).forEach((r) => {
      if (r.orderId && r.product && Number(r.qty) > 0)
        m.set(`${r.orderId}::${r.product}`, Number(r.qty));
    });
    return m;
  }, [store.stockOuts]);

  // key "ID заказа::товар" -> сколько не поместилось (шт) — товар был в
  // наличии, но физически не увезли (не хватило места в развозке).
  // Отдельная от "не хватает" отметка, свой лист на бэкенде, тоже по
  // конкретному заказу.
  const notFitMap = useMemo(() => {
    const m = new Map();
    (Array.isArray(store.notFits) ? store.notFits : []).forEach((r) => {
      if (r.orderId && r.product && Number(r.qty) > 0)
        m.set(`${r.orderId}::${r.product}`, Number(r.qty));
    });
    return m;
  }, [store.notFits]);

  const handleToggleStatus = async (oid, nextStatus) => {
    setStatusBusy((prev) => new Set(prev).add(oid));
    try {
      await mutate(
        () => updateStatus(oid, nextStatus),
        ["orders"],
        (prev) => {
          const list = Array.isArray(prev.orders) ? prev.orders : [];
          return {
            ...prev,
            orders: list.map((r) =>
              r.orderId === oid ? { ...r, status: nextStatus } : r,
            ),
          };
        },
      );
      toast(`Статус: ${nextStatus}`, "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setStatusBusy((prev) => {
        const next = new Set(prev);
        next.delete(oid);
        return next;
      });
    }
  };

  // Отмечается по ID конкретного заказа (не по дате) — см. комментарий у
  // stockOutMap выше.
  const handleSetStockOut = async (orderId, product, qty) => {
    const key = `${orderId}::${product}`;
    setStockOutBusy((prev) => new Set(prev).add(key));
    try {
      await mutate(
        () => setStockOut(orderId, product, qty),
        ["stockOuts"],
        (prev) => {
          const list = Array.isArray(prev.stockOuts) ? prev.stockOuts : [];
          const idx = list.findIndex(
            (r) => r.orderId === orderId && r.product === product,
          );
          let nextList;
          if (qty > 0) {
            const entry = { orderId, product, qty };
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
      toast(qty > 0 ? `Не хватает: ${qty} шт` : "Отметка снята", "ok");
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

  const handleSetNotFit = async (orderId, product, qty) => {
    const key = `${orderId}::${product}`;
    setNotFitBusy((prev) => new Set(prev).add(key));
    try {
      await mutate(
        () => setNotFit(orderId, product, qty),
        ["notFits"],
        (prev) => {
          const list = Array.isArray(prev.notFits) ? prev.notFits : [];
          const idx = list.findIndex(
            (r) => r.orderId === orderId && r.product === product,
          );
          let nextList;
          if (qty > 0) {
            const entry = { orderId, product, qty };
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
      toast(qty > 0 ? `Не поместилось: ${qty} шт` : "Отметка снята", "ok");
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

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <Btn
          variant={view === "production" ? "primary" : "ghost"}
          onClick={() => setView("production")}
        >
          🏭 Производство
        </Btn>
        <Btn
          variant={view === "delivery" ? "primary" : "ghost"}
          onClick={() => setView("delivery")}
        >
          🚚 Развозка
          {overdueCount > 0 && (
            <span
              style={{
                marginLeft: 6,
                background: "var(--red)",
                color: "#fff",
                borderRadius: 20,
                padding: "1px 7px",
                fontSize: 11,
                fontWeight: 800,
              }}
            >
              {overdueCount}
            </span>
          )}
        </Btn>
      </div>

      {view === "production" ? (
        <ProductionView
          data={data}
          orders={orders}
          stockOutMap={stockOutMap}
          notFitMap={notFitMap}
          search={search}
          prices={prices}
          isMobile={isMobile}
          isTablet={isTablet}
          onSetStockOut={handleSetStockOut}
          stockOutBusy={stockOutBusy}
          onSetNotFit={handleSetNotFit}
          notFitBusy={notFitBusy}
        />
      ) : (
        <DeliveryView
          orders={orders}
          clients={clients}
          stockOutMap={stockOutMap}
          notFitMap={notFitMap}
          search={search}
          prices={prices}
          isMobile={isMobile}
          onToggleStatus={handleToggleStatus}
          statusBusy={statusBusy}
          onSetStockOut={handleSetStockOut}
          stockOutBusy={stockOutBusy}
          onSetNotFit={handleSetNotFit}
          notFitBusy={notFitBusy}
        />
      )}
    </>
  );
}
