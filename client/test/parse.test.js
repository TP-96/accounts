import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt, amountsIn, findDate } from '../src/lib/receipt/parse.js';

const today = new Date(2026, 9, 26); // Oct 26 2026

test('grocery receipt: merchant, total, tax, date, items', () => {
  const text = `
COSTCO
WHOLESALE
Hamilton #548
1330 S Service Rd
Stoney Creek ON L8E 5C5
E 1234567 KS ORGANIC EGGS 8.99
E 789012 BANANAS 2.49
  445566 PAPER TOWEL 24.99 H
E 112233 MILK 2L 5.79
SUBTOTAL 42.26
HST 13% 3.25
**** TOTAL 45.51
VISA TEND 45.51
CHANGE 0.00
10/18/2026 14:22
`;
  const r = parseReceipt(text, { today });
  assert.equal(r.merchant, 'Costco');
  assert.equal(r.category, 'groceries');
  assert.equal(r.totalCents, 4551);
  assert.equal(r.confidence.total, 'high');
  assert.equal(r.subtotalCents, 4226);
  assert.equal(r.taxCents, 325);
  assert.equal(r.date, '2026-10-18');
  assert.deepEqual(r.items.map((i) => i.cents), [899, 249, 2499, 579]);
  assert.equal(r.items[2].name, 'Paper Towel');
  assert.match(r.description, /Bananas: \$2\.49/);
});

test('restaurant with tip and messy OCR', () => {
  const text = `
The Burnt Toast Cafe
(905) 555-0199
Server: Alex   Table 12
Oct 22, 2026  7:41 PM
2 Burger 32.OO
1 Fries 6.5O
1 Lemonade 4. 25
Subtotal S42.75
GST/HST 5.56
Tip 8.00
Total $56.31
Mastercard $56.31
`;
  const r = parseReceipt(text, { today });
  assert.equal(r.merchant, 'The Burnt Toast Cafe');
  assert.equal(r.category, 'food');
  assert.equal(r.totalCents, 5631);
  assert.equal(r.tipCents, 800);
  assert.equal(r.date, '2026-10-22');
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].cents, 3200);
  assert.equal(r.items[2].cents, 425);
});

test('utility bill: amount due wins over other numbers', () => {
  const text = `
Alectra Utilities
Account Number 1234 5678 90
Billing period Sep 12, 2026 - Oct 11, 2026
Electricity 98.40
Delivery 22.10
HST 15.67
Previous balance 0.00
Amount Due $136.17
Due date: Nov 4, 2026
`;
  const r = parseReceipt(text, { today });
  assert.equal(r.merchant, 'Alectra');
  assert.equal(r.category, 'utilities');
  assert.equal(r.totalCents, 13617);
  assert.equal(r.date, '2026-10-11', 'future due date is ignored');
});

test('cash payment: tendered amount is not the total', () => {
  const r = parseReceipt(`NO FRILLS\nBREAD 3.49\nTOTAL 3.49\nCASH 20.00\nCHANGE 16.51`, { today });
  assert.equal(r.totalCents, 349);
  assert.equal(r.merchant, 'No Frills');
});

test('no total keyword: falls back to subtotal+tax, then largest amount', () => {
  assert.equal(parseReceipt('Shop\nSub-total 10.00\nHST 1.30', { today }).totalCents, 1130);
  assert.equal(parseReceipt('Corner store\nchips 2.50\nsoda 1.99', { today }).totalCents, 250);
});

test('OCR typo in merchant still matches', () => {
  assert.equal(parseReceipt('C0STC0 WH0LESALE\nTOTAL 10.00', { today }).merchant, 'Costco');
  assert.equal(parseReceipt('Walrnart Supercentre\nTOTAL 10.00', { today }).merchant, 'Walmart');
});

test('amount and date helpers', () => {
  assert.deepEqual(amountsIn('Item 1,234.56').map((a) => a.cents), [123456]);
  assert.deepEqual(amountsIn('Coupon 2.00-').map((a) => a.cents), [-200]);
  assert.deepEqual(amountsIn('HST 13% 3.25').map((a) => a.cents), [325]);
  assert.equal(findDate(['2026-10-01'], today), '2026-10-01');
  assert.equal(findDate(['26/10/2026'], today), '2026-10-26');
  assert.equal(findDate(['26 Oct 26'], today), '2026-10-26');
  assert.equal(findDate(['12/31/2029'], today), null);
});

test('empty input is safe', () => {
  const r = parseReceipt('', { today });
  assert.equal(r.totalCents, null);
  assert.equal(r.merchant, null);
  assert.deepEqual(r.items, []);
});

test('stores across Canada fill in a name and category, accents or not', () => {
  const cases = [
    ['SHOPPERS\n2026-10-20\nTOTAL 4.50\nCASH 20.00\nCHANGE 15.50', 'Shoppers', 'household', 450],
    ['IGA\n2026-10-21\nSOUS-TOTAL 20,00\nTPS 1,00\nTVQ 2,00\nTOTAL 23,00', 'IGA', 'groceries', 2300],
    ['MAXI\n21/10/2026\nTOTAL 12,50 $', 'Maxi', 'groceries', 1250],
    ['HYDRO-QUEBEC\nFacture\n2026-10-01\nTOTAL 88,20', 'Hydro-Québec', 'utilities', 8820],
    ['VIDEOTRON\n2026-10-01\nTOTAL 95.00', 'Vidéotron', 'internet', 9500],
    ['WALMART SUPERCENTRE\n2026-10-01\nTOTAL 5.00', 'Walmart', 'groceries', 500],
  ];
  for (const [text, title, category, cents] of cases) {
    const r = parseReceipt(text, { today });
    assert.equal(r.title, title, text);
    assert.equal(r.category, category, text);
    assert.equal(r.totalCents, cents, text);
  }
});

test('Quebec receipt: sous-total, TPS and TVQ are not items, and units stay on item names', () => {
  const text = `METRO
1234 RUE SAINT-DENIS
MONTREAL QC
2026-10-20 18:42
LAIT 2% 2 L 5.49
OEUFS DOUZ 4.99
POMMES 1.2 KG 4.56
PAIN BLANC 3.29 H
SOUS-TOTAL 18.33
TPS 5% 0.00
TVQ 9.975% 0.00
TOTAL 18.33
VISA 18.33`;
  const r = parseReceipt(text, { today });
  assert.equal(r.totalCents, 1833);
  assert.equal(r.subtotalCents, 1833);
  assert.deepEqual(r.items.map((i) => i.name), ['Lait 2% 2 L', 'Oeufs Douz', 'Pommes 1.2 Kg', 'Pain Blanc']);
});

test('Quebec receipt: the "Montant" payment line is the total, not an item', () => {
  const text = `MAXI
2026-10-22
FROMAGE 7,99
CAFE 12,49
SOUS-TOTAL 20,48
TPS 0,00
TVQ 0,00
TOTAL 20,48
MONTANT 20,48`;
  const r = parseReceipt(text, { today });
  assert.equal(r.totalCents, 2048);
  assert.ok(!r.items.some((i) => /montant/i.test(i.name)), 'no Montant item');
});
