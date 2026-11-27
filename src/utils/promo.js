// Цена товара. Единая для всех рынков; у конкретного клиента может быть своя
// цена (лист «ЦеныКлиентов», приходит в priceRow.clientPrices).
const norm = (s) =>
  String(s || "")
    .trim()
    .toLowerCase();

export function priceOf(priceRow, market, client) {
  if (!priceRow) return 0;
  const cp = priceRow.clientPrices;
  if (client && cp) {
    const k = norm(client);
    for (const name of Object.keys(cp)) {
      if (norm(name) === k && Number(cp[name]) > 0) return Number(cp[name]);
    }
  }
  return Number(priceRow.price || 0);
}
