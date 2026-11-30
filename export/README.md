# Nordlicht Werkzeuge GmbH: data export

**Data export** · Six files from the previous accounting system · Synthetic, treat as real

Nordlicht Werkzeuge GmbH is a fictional German tool wholesaler. All data is synthetic, but treat it as real customer data: it contains names, e-mail addresses and bank account numbers.

The company exported these files from its old accounting system. We have not cleaned or changed them.

| File | Contents |
|---|---|
| `partners.csv` | Customers (`K…`) and suppliers (`L…`): name, country, VAT id, IBAN, contact |
| `invoices.csv` | Outgoing invoices (`RE-…`) and incoming supplier invoices (`ER-…`), including credit notes (`Gutschrift`). German column names and number format |
| `invoices_delta_2026-10-31.csv` | A second export taken a month later. Same format. Load it after the first |
| `bank_transactions.json` | Bank account statement: incoming and outgoing payments, January–November 2026 |
| `fx_rates.csv` | Daily USD reference rates, quoted as USD per 1 EUR |
| `chart_of_accounts.csv` | The accounts the company books to (German SKR04 standard chart, subset) |

Glossary for the German fields:

| Term | Meaning |
|---|---|
| Rechnungsnr | Invoice number |
| Partnernr | Partner (customer or supplier) number |
| Datum / Faellig | Invoice date / due date |
| Waehrung | Currency |
| Netto / USt / Brutto | Net amount / VAT (Umsatzsteuer) / gross amount |
| USt-Satz | VAT rate in percent |
| Art: Rechnung / Gutschrift | Type: invoice / credit note |
| Beschreibung | Description |

Nothing else is documented. Part of the work is finding out what the data says.
