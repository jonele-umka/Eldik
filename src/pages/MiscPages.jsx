import { useState, useMemo } from "react";
import { fmtM, filterSearch, unique, paginate } from "../utils/index.js";
import {
  KPI,
  Select,
  TableWrap,
  TR,
  TD,
  TH,
  MoneyCell,
  Pagination,
} from "../components/UI.jsx";
import {
  Btn,
  IconBtn,
  Modal,
  Field,
  TextInput,
  TextArea,
  DateField,
  SelectField,
  Toolbar,
  todayString,
} from "../components/Form.jsx";
import { S } from "../utils/styles.js";
import { useData, AFFECTS } from "../store/DataContext.jsx";
import { useUI } from "../store/UIContext.jsx";
import {
  deleteClient,
  deleteExpense,
  saveClient,
  saveExpense,
  saveReturn,
  updateReturn,
  deleteReturn,
  updateClient,
  updateExpense,
  saveNote,
  updateNote,
  toggleNote,
  deleteNote,
} from "../services/api.js";
import { priceOf } from "../utils/promo.js";

/* =============================================================================
   ВОЗВРАТЫ — просмотр + оформление возврата без привязки к заказу
============================================================================= */
export function ReturnsPage({ data, search }) {
  // записи переоценки цен (REP_) показываются только в карточке клиента
  const arr = (data || []).filter(
    (r) => !String(r.id || "").startsWith("REP_"),
  );
  const { data: store, mutate } = useData();
  const { toast, confirm } = useUI();

  const clients = Array.isArray(store.clients) ? store.clients : [];
  const prices = Array.isArray(store.prices) ? store.prices : [];

  const [open, setOpen] = useState(false);
  const emptyForm = {
    market: "",
    client: "",
    date: todayString(),
    items: [{ product: "", quantity: "1", name: "", price: "" }],
  };
  const [form, setForm] = useState(emptyForm);
  const [groupEdit, setGroupEdit] = useState(null); // правка возврата клиента за день
  const MANUAL = "__manual__";
  const [saving, setSaving] = useState(false);

  // Выбрал товар в последней строке — снизу сразу появляется новая строка,
  // чтобы можно было выбрать следующий товар без лишних нажатий.
  const setItem = (i, patch) =>
    setForm((f) => {
      const items = f.items.map((it, j) =>
        j === i ? { ...it, ...patch } : it,
      );
      if (patch.product && i === items.length - 1)
        items.push({ product: "", quantity: "1", name: "", price: "" });
      return { ...f, items };
    });
  const addItem = () =>
    setForm((f) => ({
      ...f,
      items: [...f.items, { product: "", quantity: "1", name: "", price: "" }],
    }));
  const removeItem = (i) =>
    setForm((f) => ({
      ...f,
      items: f.items.length > 1 ? f.items.filter((_, j) => j !== i) : f.items,
    }));

  const markets = useMemo(
    () => [...new Set(clients.map((c) => c.market).filter(Boolean))].sort(),
    [clients],
  );
  const marketClients = useMemo(
    () => clients.filter((c) => c.market === form.market).map((c) => c.name),
    [clients, form.market],
  );

  // Новые сверху: по дате и времени возврата (dd.MM.yyyy HH:mm:ss) — убывание;
  // при одинаковом времени позже добавленные выше.
  const filtered = useMemo(() => {
    const key = (d) => {
      const [date = "", time = "00:00:00"] = String(d || "")
        .trim()
        .split(" ");
      const [dd, mm, yy] = date.split(".");
      return Number(
        `${yy || 0}${(mm || "0").padStart(2, "0")}${(dd || "0").padStart(2, "0")}${time.replace(/:/g, "").padStart(6, "0")}`,
      );
    };
    return filterSearch(arr, ["client", "product"], search)
      .map((r, i) => ({ r, i }))
      .sort((a, b) => key(b.r.date) - key(a.r.date) || b.i - a.i)
      .map((x) => x.r);
  }, [arr, search]);
  const isRep = (r) => String(r.id || "").startsWith("REP_");
  const realRets = filtered.filter((r) => !isRep(r));
  const repRets = filtered.filter(isRep);
  const total = realRets.reduce((s, r) => s + Number(r.amount || 0), 0);
  const repTotal = repRets.reduce((s, r) => s + Number(r.amount || 0), 0);

  // Товары, которые выбранный клиент заказывал (по ВСЕМ его заказам):
  // сколько куплено, сколько уже возвращено, средняя цена покупки.
  // Возврат сам раскладывается по его заказам (новые первыми).
  const normC = (x) =>
    String(x || "")
      .trim()
      .toLowerCase();
  const bought = useMemo(() => {
    const map = {};
    if (!form.client) return map;
    (Array.isArray(store.orders) ? store.orders : [])
      .filter((r) => normC(r.client) === normC(form.client))
      .forEach((r) => {
        const k = String(r.product || "").trim();
        if (!k) return;
        const m = map[k] || (map[k] = { qty: 0, sum: 0, returned: 0 });
        m.qty += Number(r.quantity || 0);
        m.sum += Number(r.total || 0);
      });
    arr
      .filter((r) => normC(r.client) === normC(form.client))
      .forEach((r) => {
        const k = String(r.product || "").trim();
        if (map[k]) map[k].returned += Number(r.quantity || 0);
      });
    return map;
  }, [store.orders, arr, form.client]);
  const catalogPrice = (name) =>
    priceOf(
      prices.find((p) => p.product === name),
      form.market,
    );
  const boughtList = Object.keys(bought).sort((a, b) =>
    a.localeCompare(b, "ru"),
  );
  const leftOf = (k) =>
    Math.max(0, (bought[k]?.qty || 0) - (bought[k]?.returned || 0));
  const avgPrice = (k) => (bought[k]?.qty ? bought[k].sum / bought[k].qty : 0);

  const save = async () => {
    if (!form.client) return toast("Выберите клиента", "err");

    // одинаковые товары в списке складываем; товар вне заказов клиента
    // выбирается из каталога, цена — из каталога
    const merged = {};
    for (const it of form.items) {
      if (!it.product) continue;
      const manual = it.product === MANUAL;
      const name = manual ? String(it.name || "").trim() : it.product;
      if (!name) return toast("Выберите товар из каталога", "err");
      const q = Number(String(it.quantity).replace(",", "."));
      if (!q || q <= 0) return toast(`Укажите количество: ${name}`, "err");
      const manualPrice = manual ? catalogPrice(name) : 0;
      if (manual && !(manualPrice > 0))
        return toast(`В каталоге нет цены: ${name}`, "err");
      const m = merged[name] || (merged[name] = { q: 0, manualPrice });
      m.q += q;
    }
    const list = Object.entries(merged).map(([product, m]) => [
      product,
      m.q,
      m.manualPrice,
    ]);
    if (!list.length) return toast("Выберите хотя бы один товар", "err");
    for (const [product, q] of list) {
      if (bought[product] && q > leftOf(product))
        return toast(
          `${product}: можно вернуть не более ${leftOf(product)} шт`,
          "err",
        );
    }

    try {
      setSaving(true);
      // по одному и по очереди: каждый следующий возврат учитывает
      // предыдущий (остаток по заказам считается на сервере)
      let done = 0;
      let failed = null;
      await mutate(async () => {
        for (const [product, q, manualPrice] of list) {
          const price =
            manualPrice ||
            avgPrice(product) ||
            priceOf(
              prices.find((p) => p.product === product),
              form.market,
            );
          try {
            await saveReturn({
              client: form.client,
              market: form.market,
              product,
              quantity: q,
              price,
              returnDate: form.date || todayString(),
            });
            done++;
          } catch (e) {
            // не бросаем наружу — иначе уже сохранённые товары не
            // попадут в обновление экрана
            failed = `${product}: ${e.message}`;
            break;
          }
        }
      }, AFFECTS.return);
      if (failed) {
        toast(
          `Сохранено ${done} из ${list.length}. Не получилось — ${failed}`,
          "err",
        );
        // сохранённые убираем из формы, остальные оставляем для повтора
        const rest = list.slice(done).map(([product, q, mp]) =>
          mp
            ? {
                product: MANUAL,
                name: product,
                price: "",
                quantity: String(q),
              }
            : { product, quantity: String(q), name: "", price: "" },
        );
        setForm((f) => ({ ...f, items: rest.length ? rest : f.items }));
        return;
      }
      toast(
        list.length > 1
          ? `Возврат сохранён: ${list.length} товара`
          : "Возврат сохранён",
        "ok",
      );
      setOpen(false);
      setForm(emptyForm);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const dayOf = (d) => String(d || "").split(" ")[0];

  // Открыть возврат: все товары этого клиента за этот день — в одном окне
  const openGroup = (r) => {
    const day = dayOf(r.date);
    const rows = arr
      .filter(
        (x) =>
          normC(x.client) === normC(r.client) &&
          dayOf(x.date) === day &&
          !String(x.id || "").startsWith("REP_"),
      )
      .map((x) => ({
        id: x.id,
        product: x.product,
        quantity: String(x.quantity),
        price: String(x.price),
        date: dayOf(x.date),
        o: {
          product: x.product,
          q: Number(x.quantity),
          p: Number(x.price),
          d: dayOf(x.date),
        },
      }));
    const market =
      clients.find((c) => normC(c.name) === normC(r.client))?.market ||
      r.market ||
      "";
    setGroupEdit({
      client: r.client,
      market,
      date: day,
      origDate: day,
      rows,
      newItems: [{ product: "", quantity: "1" }],
    });
  };

  const setGRow = (id, patch) =>
    setGroupEdit((g) => ({
      ...g,
      rows: g.rows.map((x) => (x.id === id ? { ...x, ...patch } : x)),
    }));
  const setGNew = (i, patch) =>
    setGroupEdit((g) => {
      const items = g.newItems.map((it, j) =>
        j === i ? { ...it, ...patch } : it,
      );
      if (patch.product && i === items.length - 1)
        items.push({ product: "", quantity: "1" });
      return { ...g, newItems: items };
    });
  const removeGNew = (i) =>
    setGroupEdit((g) => ({
      ...g,
      newItems:
        g.newItems.length > 1
          ? g.newItems.filter((_, j) => j !== i)
          : g.newItems,
    }));

  const deleteInGroup = (row) =>
    confirm({
      title: "Удалить возврат?",
      text: `${row.product}, ${row.quantity} шт. Долг клиента вернётся на эту сумму.`,
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(() => deleteReturn(row.id), AFFECTS.return);
          setGroupEdit((g) =>
            g ? { ...g, rows: g.rows.filter((x) => x.id !== row.id) } : g,
          );
          toast("Возврат удалён", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  const saveGroup = async () => {
    const g = groupEdit;
    for (const r of g.rows) {
      const q = Number(String(r.quantity).replace(",", "."));
      const pr = Number(String(r.price).replace(",", "."));
      if (!(q > 0)) return toast(`Укажите количество: ${r.product}`, "err");
      if (!(pr >= 0)) return toast(`Укажите цену: ${r.product}`, "err");
    }
    const merged = {};
    for (const it of g.newItems) {
      if (!it.product) continue;
      const q = Number(String(it.quantity).replace(",", "."));
      if (!(q > 0)) return toast(`Укажите количество: ${it.product}`, "err");
      merged[it.product] = (merged[it.product] || 0) + q;
    }
    const newList = Object.entries(merged).map(([product, q]) => [
      product,
      q,
      priceOf(
        prices.find((p) => p.product === product),
        g.market,
      ),
    ]);
    for (const [product, , price] of newList)
      if (!(price > 0)) return toast(`В каталоге нет цены: ${product}`, "err");

    try {
      setSaving(true);
      await mutate(async () => {
        for (const r of g.rows) {
          const q = Number(String(r.quantity).replace(",", "."));
          const pr = Number(String(r.price).replace(",", "."));
          const changed =
            r.product !== r.o.product ||
            q !== r.o.q ||
            pr !== r.o.p ||
            r.date !== r.o.d;
          if (!changed) continue;
          await updateReturn({
            id: r.id,
            product: r.product,
            quantity: q,
            price: pr,
            date: r.date,
          });
        }
        for (const [product, q, price] of newList) {
          await saveReturn({
            client: g.client,
            market: g.market,
            product,
            quantity: q,
            price,
            returnDate: g.date,
          });
        }
      }, AFFECTS.return);
      toast("Возврат сохранён", "ok");
      setGroupEdit(null);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const removeReturn = (r) =>
    confirm({
      title: "Удалить возврат?",
      text: `${r.client} — ${r.product}, ${r.quantity} шт, ${fmtM(r.amount)}. Долг клиента вернётся на эту сумму.`,
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(() => deleteReturn(r.id), AFFECTS.return);
          toast("Возврат удалён", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  return (
    <>
      <div style={S.kpiGrid}>
        <KPI label="Возвратов" value={realRets.length} color="var(--yellow)" />
        <KPI
          label="Сумма возвратов"
          value={fmtM(total)}
          color="var(--yellow)"
        />
        {repRets.length > 0 && (
          <KPI
            label="Переоценки (снижение цен)"
            value={fmtM(repTotal)}
            color="var(--accent)"
          />
        )}
      </div>

      <Toolbar style={{ justifyContent: "flex-end", gap: 8 }}>
        <Btn variant="warn" onClick={() => setOpen(true)}>
          ↩️ Оформить возврат
        </Btn>
      </Toolbar>

      <TableWrap title="Возвраты" count={`${filtered.length} записей`}>
        <thead>
          <tr style={{ background: "var(--s2)" }}>
            {["Дата", "Клиент", "Товар", "Кол-во", "Цена", "Сумма", ""].map(
              (h) => (
                <TH key={h}>{h}</TH>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {filtered.length === 0 ? (
            <tr>
              <td
                colSpan={7}
                style={{
                  textAlign: "center",
                  padding: 40,
                  color: "var(--muted)",
                }}
              >
                Нет данных
              </td>
            </tr>
          ) : (
            filtered.map((r, i) => (
              <TR key={r.id || i}>
                <TD style={{ color: "var(--muted)" }}>
                  {String(r.date || "").split(" ")[0] || "—"}
                </TD>
                <TD>
                  <b>{r.client}</b>
                </TD>
                <TD style={isRep(r) ? { color: "var(--accent)" } : undefined}>
                  {r.product}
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
                  <div style={{ display: "flex", gap: 6 }}>
                    {!isRep(r) && (
                      <IconBtn title="Изменить" onClick={() => openGroup(r)}>
                        ✏️
                      </IconBtn>
                    )}
                    <IconBtn
                      title="Удалить"
                      color="var(--red)"
                      onClick={() => removeReturn(r)}
                    >
                      🗑
                    </IconBtn>
                  </div>
                </TD>
              </TR>
            ))
          )}
        </tbody>
      </TableWrap>

      <Modal
        open={open}
        onClose={() => !saving && setOpen(false)}
        title="Возврат товара"
        subtitle="Спишется из заказов клиента, где есть товар"
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={saving}
            >
              Отмена
            </Btn>
            <Btn variant="warn" onClick={save} loading={saving}>
              Сохранить возврат
            </Btn>
          </>
        }
      >
        <Field
          label="Дата возврата"
          hint="Когда привезли возврат — по этой дате он попадёт в Финансы"
        >
          <DateField
            value={form.date}
            onChange={(v) => setForm({ ...form, date: v })}
          />
        </Field>
        <Field label="Рынок">
          <SelectField
            value={form.market}
            onChange={(v) =>
              setForm({
                ...form,
                market: v,
                client: "",
                items: [{ product: "", quantity: "1", name: "", price: "" }],
              })
            }
            options={markets}
            placeholder="— выберите —"
          />
        </Field>
        <Field label="Клиент">
          <SelectField
            value={form.client}
            onChange={(v) =>
              setForm({
                ...form,
                client: v,
                items: [{ product: "", quantity: "1", name: "", price: "" }],
              })
            }
            options={marketClients}
            placeholder="— выберите —"
          />
        </Field>
        {form.items.map((it, i) => (
          <div
            key={i}
            style={{
              display: "flex",
              gap: 8,
              alignItems: "flex-end",
              flexWrap: "wrap",
            }}
          >
            <div style={{ flex: 2, minWidth: 170 }}>
              <Field label={i === 0 ? "Товар" : ""}>
                <SelectField
                  value={it.product}
                  onChange={(v) => setItem(i, { product: v })}
                  options={[
                    ...(boughtList.length
                      ? boughtList
                          .filter(
                            (k) =>
                              k === it.product ||
                              !form.items.some((x) => x.product === k),
                          )
                          .map((k) => ({
                            value: k,
                            label: `${k} — можно ${leftOf(k)} шт`,
                          }))
                      : prices
                          .filter(
                            (p) =>
                              p.product === it.product ||
                              !form.items.some((x) => x.product === p.product),
                          )
                          .map((p) => ({
                            value: p.product,
                            label: p.product,
                          }))),
                    { value: MANUAL, label: "➕ Другой товар (из каталога)" },
                  ]}
                  placeholder={
                    form.client ? "— выберите —" : "— сначала клиента —"
                  }
                />
              </Field>
            </div>
            <div style={{ flex: 1, minWidth: 90 }}>
              <Field label={i === 0 ? "Кол-во" : ""}>
                <TextInput
                  inputMode="numeric"
                  value={it.quantity}
                  onChange={(e) =>
                    setItem(i, {
                      quantity:
                        it.product === MANUAL
                          ? e.target.value.replace(/[^\d.,]/g, "")
                          : e.target.value.replace(/\D/g, ""),
                    })
                  }
                />
              </Field>
            </div>
            {it.product === MANUAL && (
              <div style={{ flex: "1 1 100%", minWidth: 170 }}>
                <Field
                  label="Товар из каталога"
                  hint={
                    it.name
                      ? `Цена из каталога: ${fmtM(catalogPrice(it.name))} за ед. Если товара нет в заказах клиента, сумма уменьшит его начальный остаток`
                      : "Для товара, которого нет в заказах клиента (например, отправленного до учёта в системе)"
                  }
                >
                  <SelectField
                    value={it.name}
                    onChange={(v) => setItem(i, { name: v })}
                    options={prices.map((p) => ({
                      value: p.product,
                      label: p.product,
                    }))}
                    placeholder="— выберите из каталога —"
                  />
                </Field>
              </div>
            )}
            {form.items.length > 1 && (
              <Btn
                size="sm"
                variant="ghost"
                onClick={() => removeItem(i)}
                style={{ marginBottom: 12 }}
              >
                ✕
              </Btn>
            )}
          </div>
        ))}
        <Btn variant="ghost" onClick={addItem} style={{ marginBottom: 8 }}>
          + Добавить товар
        </Btn>
        {(() => {
          const est = form.items.reduce(
            (sum, it) =>
              sum +
              (it.product === MANUAL
                ? Number(String(it.quantity).replace(",", ".") || 0) *
                  (it.name ? catalogPrice(it.name) : 0)
                : bought[it.product]
                  ? Number(it.quantity || 0) * avgPrice(it.product)
                  : 0),
            0,
          );
          return est > 0 ? (
            <div style={{ fontSize: 12, color: "var(--muted)" }}>
              ≈ {fmtM(est)} · спишется из его заказов, где эти товары есть
              (сначала новые)
            </div>
          ) : null;
        })()}
      </Modal>

      <Modal
        open={!!groupEdit}
        onClose={() => !saving && setGroupEdit(null)}
        title={groupEdit ? `Возврат: ${groupEdit.client}` : "Возврат"}
        subtitle="Все товары этого возврата — здесь. Можно менять, удалять и добавлять"
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setGroupEdit(null)}
              disabled={saving}
            >
              Закрыть
            </Btn>
            <Btn variant="warn" onClick={saveGroup} loading={saving}>
              Сохранить
            </Btn>
          </>
        }
      >
        {groupEdit && (
          <>
            {groupEdit.rows.map((r) => (
              <div
                key={r.id}
                style={{
                  borderTop: "1px solid var(--b1)",
                  paddingTop: 8,
                  marginTop: 4,
                }}
              >
                <Field label="Товар">
                  <SelectField
                    value={r.product}
                    onChange={(v) => {
                      const row = prices.find((p) => p.product === v);
                      setGRow(r.id, {
                        product: v,
                        price: row
                          ? String(priceOf(row, groupEdit.market))
                          : r.price,
                      });
                    }}
                    options={[
                      ...(prices.some((p) => p.product === r.product)
                        ? []
                        : [{ value: r.product, label: r.product }]),
                      ...prices.map((p) => ({
                        value: p.product,
                        label: p.product,
                      })),
                    ]}
                  />
                </Field>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    alignItems: "flex-end",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ flex: 2, minWidth: 140 }}>
                    <Field label="Дата возврата">
                      <DateField
                        value={r.date}
                        onChange={(v) => setGRow(r.id, { date: v })}
                      />
                    </Field>
                  </div>
                  <div style={{ flex: 1, minWidth: 70 }}>
                    <Field label="Кол-во">
                      <TextInput
                        inputMode="decimal"
                        value={r.quantity}
                        onChange={(e) =>
                          setGRow(r.id, {
                            quantity: e.target.value.replace(/[^\d.,]/g, ""),
                          })
                        }
                      />
                    </Field>
                  </div>
                  <div style={{ flex: 1, minWidth: 80 }}>
                    <Field label="Цена">
                      <TextInput
                        inputMode="decimal"
                        value={r.price}
                        onChange={(e) =>
                          setGRow(r.id, {
                            price: e.target.value.replace(/[^\d.,]/g, ""),
                          })
                        }
                      />
                    </Field>
                  </div>
                  <div style={{ marginBottom: 12 }}>
                    <IconBtn
                      title="Удалить"
                      color="var(--red)"
                      onClick={() => deleteInGroup(r)}
                    >
                      🗑
                    </IconBtn>
                  </div>
                </div>
              </div>
            ))}

            <div
              style={{
                fontSize: 12.5,
                fontWeight: 600,
                margin: "14px 0 6px",
                color: "var(--muted)",
              }}
            >
              Добавить ещё товары
            </div>
            <Field label="Дата для новых товаров">
              <DateField
                value={groupEdit.date}
                onChange={(v) => setGroupEdit({ ...groupEdit, date: v })}
              />
            </Field>
            {groupEdit.newItems.map((it, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "flex-end",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ flex: 2, minWidth: 170 }}>
                  <Field label="">
                    <SelectField
                      value={it.product}
                      onChange={(v) => setGNew(i, { product: v })}
                      options={prices
                        .filter(
                          (p) =>
                            p.product === it.product ||
                            !groupEdit.newItems.some(
                              (x) => x.product === p.product,
                            ),
                        )
                        .map((p) => ({ value: p.product, label: p.product }))}
                      placeholder="— выберите товар —"
                    />
                  </Field>
                </div>
                <div style={{ flex: 1, minWidth: 90 }}>
                  <Field label="">
                    <TextInput
                      inputMode="decimal"
                      value={it.quantity}
                      onChange={(e) =>
                        setGNew(i, {
                          quantity: e.target.value.replace(/[^\d.,]/g, ""),
                        })
                      }
                    />
                  </Field>
                </div>
                {groupEdit.newItems.length > 1 && (
                  <Btn
                    size="sm"
                    variant="ghost"
                    onClick={() => removeGNew(i)}
                    style={{ marginBottom: 12 }}
                  >
                    ✕
                  </Btn>
                )}
              </div>
            ))}
          </>
        )}
      </Modal>
    </>
  );
}

/* =============================================================================
   РАСХОДЫ — добавление, правка, удаление
============================================================================= */
const QUICK_CATEGORIES = ["Коммуналка", "Зарплата", "Аренда", "Прочее"];

export function ExpensesPage({ data, search }) {
  const [cat, setCat] = useState("");
  const [page, setPage] = useState(1);
  const arr = data || [];

  const { mutate } = useData();
  const { toast, confirm } = useUI();

  const [editing, setEditing] = useState(null); // {id?...}
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    let r = filterSearch(arr, ["category", "comment"], search);
    if (cat) r = r.filter((x) => x.category === cat);
    return r;
  }, [arr, search, cat]);

  const total = filtered.reduce((s, r) => s + Number(r.amount || 0), 0);

  const openAdd = () =>
    setEditing({
      id: null,
      date: todayString(),
      category: "",
      amount: "",
      comment: "",
    });

  const save = async () => {
    if (!editing.category.trim()) return toast("Укажите категорию", "err");
    const amount = Number(editing.amount);
    if (!amount) return toast("Укажите сумму", "err");
    try {
      setSaving(true);
      if (editing.id) {
        await mutate(
          () =>
            updateExpense({
              id: editing.id,
              date: editing.date,
              category: editing.category.trim(),
              amount,
              comment: editing.comment,
            }),
          AFFECTS.expense,
        );
      } else {
        await mutate(
          () =>
            saveExpense({
              date: editing.date,
              category: editing.category.trim(),
              amount,
              comment: editing.comment,
            }),
          AFFECTS.expense,
        );
      }
      toast("Сохранено", "ok");
      setEditing(null);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const remove = (row) =>
    confirm({
      title: "Удалить расход?",
      text: `${row.category} — ${fmtM(row.amount)}`,
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(() => deleteExpense(row.id), AFFECTS.expense);
          toast("Удалено", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  return (
    <>
      <div style={S.kpiGrid}>
        <KPI
          label="Записей расходов"
          value={filtered.length}
          color="var(--red)"
        />
        <KPI label="Сумма расходов" value={fmtM(total)} color="var(--red)" />
      </div>

      <div style={{ ...S.filters, justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Select
            value={cat}
            onChange={(v) => {
              setCat(v);
              setPage(1);
            }}
            options={unique(arr, "category")}
            placeholder="Все категории"
          />
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn
            variant="ghost"
            onClick={() =>
              setEditing({
                id: null,
                date: todayString(),
                category: "Коммуналка",
                amount: "",
                comment: "",
              })
            }
          >
            💡 Коммуналка
          </Btn>
          <Btn
            variant="ghost"
            onClick={() =>
              setEditing({
                id: null,
                date: todayString(),
                category: "Зарплата",
                amount: "",
                comment: "",
              })
            }
          >
            👷 Зарплата
          </Btn>
          <Btn
            variant="ghost"
            onClick={() =>
              setEditing({
                id: null,
                date: todayString(),
                category: "Аванс",
                amount: "",
                comment: "",
              })
            }
          >
            💸 Взял аванс
          </Btn>
          <Btn variant="primary" onClick={openAdd}>
            + Добавить расход
          </Btn>
        </div>
      </div>

      <TableWrap
        title="Расходы"
        count={`${filtered.length} записей`}
        pagination={
          <Pagination total={filtered.length} page={page} onPage={setPage} />
        }
      >
        <thead>
          <tr style={{ background: "var(--s2)" }}>
            {["Дата", "Категория", "Сумма", "Комментарий", ""].map((h, i) => (
              <TH key={i}>{h}</TH>
            ))}
          </tr>
        </thead>
        <tbody>
          {paginate(filtered, page).length === 0 ? (
            <tr>
              <td
                colSpan={5}
                style={{
                  textAlign: "center",
                  padding: 40,
                  color: "var(--muted)",
                }}
              >
                Нет данных
              </td>
            </tr>
          ) : (
            paginate(filtered, page).map((r, i) => (
              <TR key={r.id || i}>
                <TD style={{ color: "var(--muted)" }}>
                  {r.date?.split(" ")[0] || "—"}
                </TD>
                <TD>
                  <b>{r.category}</b>
                </TD>
                <TD>
                  <MoneyCell n={r.amount} pos={false} />
                </TD>
                <TD style={{ color: "var(--muted)" }}>{r.comment || "—"}</TD>
                <TD>
                  <div style={{ display: "flex", gap: 6 }}>
                    <IconBtn
                      title="Изменить"
                      onClick={() =>
                        setEditing({
                          id: r.id,
                          date: r.date?.split(" ")[0] || "",
                          category: r.category || "",
                          amount: String(r.amount ?? ""),
                          comment: r.comment || "",
                        })
                      }
                    >
                      ✏️
                    </IconBtn>
                    <IconBtn
                      title="Удалить"
                      color="var(--red)"
                      onClick={() => remove(r)}
                    >
                      🗑
                    </IconBtn>
                  </div>
                </TD>
              </TR>
            ))
          )}
        </tbody>
      </TableWrap>

      <Modal
        open={!!editing}
        onClose={() => !saving && setEditing(null)}
        title={editing?.id ? "Изменить расход" : "Новый расход"}
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setEditing(null)}
              disabled={saving}
            >
              Отмена
            </Btn>
            <Btn variant="primary" onClick={save} loading={saving}>
              Сохранить
            </Btn>
          </>
        }
      >
        {editing && (
          <>
            <Field
              label="Дата"
              hint={
                editing.category === "Аванс"
                  ? "Дата аванса определяет, в какой период (16–15) он попадёт"
                  : undefined
              }
            >
              <DateField
                value={editing.date}
                onChange={(v) => setEditing({ ...editing, date: v })}
              />
            </Field>
            <Field label="Категория">
              <TextInput
                placeholder="Например: Коммуналка"
                value={editing.category}
                onChange={(e) =>
                  setEditing({ ...editing, category: e.target.value })
                }
              />
              <div
                style={{
                  display: "flex",
                  gap: 6,
                  flexWrap: "wrap",
                  marginTop: 8,
                }}
              >
                {QUICK_CATEGORIES.map((c) => (
                  <Btn
                    key={c}
                    size="sm"
                    variant={editing.category === c ? "primary" : "ghost"}
                    onClick={() => setEditing({ ...editing, category: c })}
                  >
                    {c}
                  </Btn>
                ))}
              </div>
            </Field>
            <Field label="Сумма, сом">
              <TextInput
                inputMode="numeric"
                value={editing.amount}
                onChange={(e) =>
                  setEditing({ ...editing, amount: e.target.value })
                }
              />
            </Field>
            <Field
              label="Комментарий"
              hint="Например: кому зарплата или за что коммуналка"
            >
              <TextInput
                placeholder="За что / кому"
                value={editing.comment || ""}
                onChange={(e) =>
                  setEditing({ ...editing, comment: e.target.value })
                }
              />
            </Field>
          </>
        )}
      </Modal>
    </>
  );
}

/* =============================================================================
   КЛИЕНТЫ — справочник с добавлением, правкой и удалением
============================================================================= */
export function ClientsPage({ data, search, onSelectClient }) {
  const [market, setMarket] = useState("");
  const arr = [...(data || [])].reverse();
  const { mutate } = useData();
  const { toast, confirm } = useUI();

  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    let r = filterSearch(arr, ["name", "market", "address", "phone"], search);
    if (market) r = r.filter((x) => x.market === market);
    return r;
  }, [arr, search, market]);

  const save = async () => {
    if (!editing.market.trim() || !editing.name.trim())
      return toast("Рынок и имя обязательны", "err");
    try {
      setSaving(true);
      const payload = {
        market: editing.market.trim(),
        name: editing.name.trim(),
        address: editing.address.trim(),
        phone: editing.phone.trim(),
      };
      if (editing.id)
        // имя клиента могло поменяться — на бэкенде оно меняется во всех
        // заказах/платежах/возвратах, поэтому перечитываем и их тоже
        await mutate(
          () => updateClient({ id: editing.id, ...payload }),
          [
            ...new Set([
              ...AFFECTS.client,
              ...AFFECTS.order,
              "returns",
              "openingBalances",
            ]),
          ],
        );
      else await mutate(() => saveClient(payload), AFFECTS.client);
      toast("Сохранено", "ok");
      setEditing(null);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const remove = (row) =>
    confirm({
      title: "Удалить клиента?",
      text: `${row.name} будет удалён из базы. История заказов останется.`,
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(() => deleteClient(row.id), AFFECTS.client);
          toast("Клиент удалён", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  return (
    <>
      <div style={{ ...S.filters, justifyContent: "space-between" }}>
        <Select
          value={market}
          onChange={setMarket}
          options={unique(arr, "market")}
          placeholder="Все рынки"
        />
        <Btn
          variant="primary"
          onClick={() =>
            setEditing({
              id: null,
              market: "",
              name: "",
              address: "",
              phone: "",
            })
          }
        >
          + Новый клиент
        </Btn>
      </div>

      <TableWrap title="Клиенты" count={`${filtered.length} клиентов`}>
        <thead>
          <tr style={{ background: "var(--s2)" }}>
            {["Рынок", "Имя", "Адрес", "Телефон", ""].map((h, i) => (
              <TH key={i}>{h}</TH>
            ))}
          </tr>
        </thead>
        <tbody>
          {filtered.length === 0 ? (
            <tr>
              <td
                colSpan={5}
                style={{
                  textAlign: "center",
                  padding: 40,
                  color: "var(--muted)",
                }}
              >
                Нет данных
              </td>
            </tr>
          ) : (
            filtered.map((r, i) => (
              <TR key={r.id || i}>
                <TD style={{ color: "var(--muted)" }}>{r.market}</TD>
                <TD>
                  <b
                    onClick={() => onSelectClient?.(r.name)}
                    style={{
                      cursor: onSelectClient ? "pointer" : "default",
                      color: onSelectClient ? "var(--accent)" : "inherit",
                    }}
                  >
                    {r.name}
                  </b>
                </TD>
                <TD style={{ color: "var(--muted)" }}>{r.address || "—"}</TD>
                <TD>
                  <span
                    style={{
                      fontFamily: "JetBrains Mono,monospace",
                      fontSize: 12.5,
                    }}
                  >
                    {r.phone || "—"}
                  </span>
                </TD>
                <TD>
                  <div style={{ display: "flex", gap: 6 }}>
                    <IconBtn
                      title="Изменить"
                      onClick={() =>
                        setEditing({
                          id: r.id,
                          market: r.market || "",
                          name: r.name || "",
                          address: r.address || "",
                          phone: r.phone || "",
                        })
                      }
                    >
                      ✏️
                    </IconBtn>
                    <IconBtn
                      title="Удалить"
                      color="var(--red)"
                      onClick={() => remove(r)}
                    >
                      🗑
                    </IconBtn>
                  </div>
                </TD>
              </TR>
            ))
          )}
        </tbody>
      </TableWrap>

      <Modal
        open={!!editing}
        onClose={() => !saving && setEditing(null)}
        title={editing?.id ? "Изменить клиента" : "Новый клиент"}
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setEditing(null)}
              disabled={saving}
            >
              Отмена
            </Btn>
            <Btn variant="primary" onClick={save} loading={saving}>
              Сохранить
            </Btn>
          </>
        }
      >
        {editing && (
          <>
            <Field label="Рынок *">
              <TextInput
                value={editing.market}
                onChange={(e) =>
                  setEditing({ ...editing, market: e.target.value })
                }
              />
              <div
                style={{
                  display: "flex",
                  gap: 6,
                  flexWrap: "wrap",
                  marginTop: 8,
                }}
              >
                {unique(arr, "market").map((m) => (
                  <Btn
                    key={m}
                    size="sm"
                    variant={editing.market === m ? "primary" : "ghost"}
                    onClick={() => setEditing({ ...editing, market: m })}
                  >
                    {m}
                  </Btn>
                ))}
              </div>
            </Field>
            <Field label="Имя клиента *">
              <TextInput
                value={editing.name}
                onChange={(e) =>
                  setEditing({ ...editing, name: e.target.value })
                }
              />
            </Field>
            <Field label="Адрес">
              <TextInput
                value={editing.address}
                onChange={(e) =>
                  setEditing({ ...editing, address: e.target.value })
                }
              />
            </Field>
            <Field label="Телефон">
              <TextInput
                value={editing.phone}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    phone: e.target.value.replace(/[^0-9+ ]/g, ""),
                  })
                }
              />
            </Field>
          </>
        )}
      </Modal>
    </>
  );
}

/* =============================================================================
   ЗАМЕТКИ
============================================================================= */
export function NotesPage({ data, search }) {
  const arr = Array.isArray(data) ? data : [];
  const { mutate } = useData();
  const { toast, confirm } = useUI();

  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const filtered = useMemo(
    () => filterSearch(arr, ["title", "text"], search),
    [arr, search],
  );

  const save = async () => {
    if (!editing.title.trim() || !editing.text.trim())
      return toast("Заполните заголовок и текст", "err");
    try {
      setSaving(true);
      if (editing.id)
        await mutate(
          () => updateNote(editing.id, editing.title, editing.text),
          AFFECTS.note,
        );
      else
        await mutate(() => saveNote(editing.title, editing.text), AFFECTS.note);
      toast("Сохранено", "ok");
      setEditing(null);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (note) => {
    try {
      setBusyId(note.id);
      await mutate(() => toggleNote(note.id, !note.completed), AFFECTS.note);
    } catch (e) {
      toast(e.message, "err");
    } finally {
      setBusyId(null);
    }
  };

  const remove = (note) =>
    confirm({
      title: "Удалить заметку?",
      text: note.title,
      danger: true,
      onConfirm: async () => {
        try {
          await mutate(() => deleteNote(note.id), AFFECTS.note);
          toast("Удалено", "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      },
    });

  return (
    <>
      <Toolbar style={{ justifyContent: "space-between" }}>
        <div style={{ fontSize: 13, color: "var(--muted)" }}>
          {filtered.length} заметок
        </div>
        <Btn
          variant="primary"
          onClick={() => setEditing({ id: null, title: "", text: "" })}
        >
          + Новая заметка
        </Btn>
      </Toolbar>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill,minmax(250px,1fr))",
          gap: 12,
        }}
      >
        {filtered.length === 0 && (
          <div
            style={{
              ...S.card,
              padding: 40,
              textAlign: "center",
              color: "var(--muted)",
            }}
          >
            Заметок пока нет
          </div>
        )}

        {filtered.map((n) => (
          <div
            key={n.id}
            style={{
              ...S.card,
              padding: 14,
              opacity: n.completed ? 0.5 : 1,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <b style={{ flex: 1, fontSize: 14 }}>{n.title}</b>
              <IconBtn
                title="Выполнено"
                disabled={busyId === n.id}
                onClick={() => toggle(n)}
              >
                {n.completed ? "✅" : "⚪"}
              </IconBtn>
            </div>
            <div
              style={{
                fontSize: 13,
                color: "var(--muted)",
                whiteSpace: "pre-wrap",
                flex: 1,
              }}
            >
              {n.text}
            </div>
            <div
              style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}
            >
              <IconBtn
                title="Изменить"
                onClick={() =>
                  setEditing({ id: n.id, title: n.title, text: n.text })
                }
              >
                ✏️
              </IconBtn>
              <IconBtn
                title="Удалить"
                color="var(--red)"
                onClick={() => remove(n)}
              >
                🗑
              </IconBtn>
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={!!editing}
        onClose={() => !saving && setEditing(null)}
        title={editing?.id ? "Изменить заметку" : "Новая заметка"}
        footer={
          <>
            <Btn
              variant="ghost"
              onClick={() => setEditing(null)}
              disabled={saving}
            >
              Отмена
            </Btn>
            <Btn variant="primary" onClick={save} loading={saving}>
              Сохранить
            </Btn>
          </>
        }
      >
        {editing && (
          <>
            <Field label="Заголовок">
              <TextInput
                value={editing.title}
                onChange={(e) =>
                  setEditing({ ...editing, title: e.target.value })
                }
              />
            </Field>
            <Field label="Текст">
              <TextArea
                value={editing.text}
                onChange={(e) =>
                  setEditing({ ...editing, text: e.target.value })
                }
              />
            </Field>
          </>
        )}
      </Modal>
    </>
  );
}
