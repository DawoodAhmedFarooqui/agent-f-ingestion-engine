# Accounting rules (proposed)

**Status: all rules (R-0, O-1 to O-11) were APPROVED on 30.11.2026 by the project owner, acting for the
finance lead (decision log D-029).** Rules or parts marked *tax advisor* are approved provisionally: they are
implemented as written, and stay listed as open questions for a real tax advisor before go-live:
- 7 % VAT on goods also sold at 19 % (O-1);
- the entertainment-cost split (O-1);
- VAT on car insurance (O-2);
- conversion of VAT on USD invoices (O-3, O-5);
- K00059's zero-rated sales without a VAT ID (O-3);
- the posting period of delta corrections (O-7);
- the foreign VAT IDs (O-11).

The text below is unchanged from the proposal that was approved.

**Readers:** the finance lead of Nordlicht Werkzeuge GmbH (business rules), their tax advisor (tax
questions) and the engineering owner (technical rules). In this take-home the finance lead is fictional, so
the project owner approves on their behalf. Rules marked *tax advisor* should still be shown to a real tax
advisor before go-live.

**Evidence:** every number below comes from the export as loaded and validated by S3/S4: corrected
invoice versions, duplicates counted once, first export plus delta. Counts are reproducible with
`npm run ingest -- export` and the tests in `apps/api/test/validation.test.ts`.

**What the export does not contain:**
- no opening balances or prior-year open items;
- no opening or closing balance on the bank statement;
- no date on which corrections were made;
- no link from a credit note to the invoice it credits;
- no exchange rates other than USD.

Several rules below exist only because of these gaps.

---

## Overview

| # | Topic | Proposed rule (short) | Approver | Blocks booking of |
|---|---|---|---|---|
| R-0 | Booking basics | Standard double entry on the SKR04 subset; posting date = document date | Finance lead | everything |
| O-1 | Account mapping | Revenue by VAT rate and country; expenses by description table | Finance lead (+ tax advisor for 7 %) | invoices |
| O-2 | Input VAT | All supplier invoices are 19 % → 1406 | Finance lead (+ tax advisor for insurance) | supplier invoices |
| O-3 | VAT anomalies | K00018 treated as German; book VAT as invoiced; flag K00043/K00059 | Finance lead + tax advisor | K00018's invoices |
| O-4 | 1-cent rounding | Book gross and VAT as stated; the cent goes to revenue/expense | Finance lead | 24 invoices |
| O-5 | Foreign currency | Rate of the document date, else last earlier rate; differences to FX accounts (to add) | Finance lead + tax advisor | USD invoices, USD payments |
| O-6 | Credit notes, refunds | Credit notes reduce the customer balance; refunds booked to the named customer, flagged | Finance lead | 40 credit notes, 8 refunds |
| O-7 | Corrections | First-export corrections: book only the valid version. Delta corrections: reverse and repost on 31.10.2026 | Finance lead + tax advisor | 5 delta corrections |
| O-8 | Payment differences | Match by invoice number; no tolerance, no automatic write-off; differences stay open | Finance lead | 79 payments |
| O-9 | Payments without invoice | Bank fees → 6855; unidentified payments → clearing account (to add) and an issue each | Finance lead | 55 transactions |
| O-10 | Duplicate partner, IBANs | Do not merge automatically; IBANs checked for format only | Finance lead (merge), engineering (IBAN) | nothing |
| O-11 | Foreign VAT IDs | Book zero-rated EU sales as invoiced (4125); flag implausible IDs | Tax advisor | nothing (flag only) |

**Accounts the chart subset does not have, but these rules need.** Adding accounts is the finance lead's
decision. The numbers shown are the usual SKR04 candidates and must be verified, not assumed:
- exchange-rate gains / losses (SKR04 usually 4840 / 6880) → O-5;
- a clearing account for unidentified payments (an SKR04 suspense account, to be chosen) → O-9;
- optionally, a separate account for the non-deductible 30 % of entertainment costs → O-1.

---

## R-0 Booking basics

**Proposed rule:**
- **Outgoing invoice:** debit 1200 receivables (gross); credit revenue (net) and output VAT (VAT).
- **Incoming invoice:** debit expense (net) and 1406 input VAT (VAT); credit 3300 payables (gross).
- **Credit notes:** the same entries with negative amounts. Equivalently, the mirror-image entry.
- **Payments:**
  - incoming: debit 1800 bank, credit 1200 receivables (customer);
  - outgoing: debit 3300 payables (supplier), credit 1800 bank.
- **Dates:** invoices are posted on the invoice date (`Datum`); payments on the bank `booking_date`.
- **Sub-ledger:** every receivable and payable line carries the partner number, so open items can be listed
  per customer and supplier.
- **Traceability:** every journal line carries the source row it was booked from and the rule that booked
  it.

**Evidence:** these are the standard accounts of the SKR04 subset in `chart_of_accounts.csv` (1200, 1800,
3300, 1406, 3806, 3801).

**Alternatives:**
- Post payments on `value_date` instead of `booking_date`. These differ by 0–2 days in the export.
- Post invoices on the due date. Not used: it would misplace revenue between periods.

**Consequence:** no opening balances exist, so all balances start at zero on 01.01.2026. Receivables from
2025 cannot appear.

**Approver:** finance lead.

---

## O-1 Account mapping

### Revenue (outgoing invoices, 1,320 after validation)

| Customer country | VAT rate | Invoices | Proposed account | VAT account |
|---|---|---|---|---|
| DE | 19 % | 862 | 4400 Erlöse 19 % USt | 3806 |
| DE | 7 % | 259 | 4300 Erlöse 7 % USt | 3801 |
| AT, DK, FR, NL, PL (EU) | 0 % | 187 (of which 50 in USD) | 4125 Steuerfreie innergemeinschaftliche Lieferungen | none |
| missing (K00018) | 19 % / 7 % | 12 | as DE, see O-3 | 3806 / 3801 |
| outside the EU | any | 0 | (4120, unused) | none |

- **Proposed rule:** the revenue account follows from the VAT rate and the customer's country, exactly as
  invoiced. Revenue is never re-classified.
- **Evidence:** every German customer is invoiced at 7 % or 19 %, and every foreign customer at 0 %. There
  are no exceptions apart from K00018 (O-3).
- **Unresolved, for the tax advisor:** **7 % is charged on the same descriptions as 19 %**. "Werkzeugsatz
  Profi" appears 71 times at 7 % and 221 times at 19 %; "Montageleistung", "Ersatzteile Lieferung" and
  "Wartungsvertrag Q" show the same pattern. Tools, spare parts, assembly and maintenance would normally not
  qualify for the reduced rate. We book what was invoiced, because changing it would require corrected
  invoices to the customers.
- **Recommendation:** book as invoiced, and list the 259 invoices at 7 % for the tax advisor.

### Expenses (incoming invoices, 450 after validation)

Supplier invoices carry no account, only a description. There are 18 distinct descriptions, each used
consistently.

| Description | Invoices | Proposed account | Confidence |
|---|---|---|---|
| Rohmaterial Stahlprofile | 34 | 5400 Wareneingang 19 % | high |
| Schrauben und Kleinteile | 12 | 5400 Wareneingang 19 % | high |
| Miete Lagerhalle | 15 | 6310 Miete | high |
| Nebenkosten Büro | 14 | 6320 Heizung und Nebenkosten | medium |
| Bürobedarf Papier Toner | 23 | 6815 Bürobedarf | high |
| Druckerpatronen und Ordner | 32 | 6815 Bürobedarf | high |
| Telefon und Internet | 24 | 6805 Telefon | high |
| Kfz-Versicherung Transporter | 25 | 6520 Kfz-Versicherungen | high (but see O-2) |
| Diesel Tankkarte | 13 | 6530 Laufende Kfz-Betriebskosten | high |
| Messestand Hannover | 23 | 6600 Werbekosten | medium |
| Bewirtung Kundentermin | 63 | 6640 Bewirtungskosten | high (account); split open |
| Rechtsberatung Vertrag | 22 | 6825 Rechts- und Beratungskosten | high |
| Beratung Digitalisierung | 37 | 6825 Rechts- und Beratungskosten | medium |
| Steuerberatung Jahresabschluss | 9 | 6827 Abschluss- und Prüfungskosten | high |
| Wartung und Lizenz Paket | 25 | 6837 Aufwendungen für Software-Lizenzen | medium |
| AWS Cloud Services Rechnung | 30 | 6837 Aufwendungen für Software-Lizenzen | low |
| Hetzner Server Miete | 22 | 6835 Mieten für Einrichtungen | low |
| Schulung + Reise | 27 | 6300 Sonstige betriebliche Aufwendungen | low |

- **Proposed rule:** the expense account comes from this table. It is a fixed lookup that the finance lead
  reviews once, not a guess per invoice. An unknown description is never booked; it becomes an issue
  instead.
- **Alternatives:**
  - Map by supplier, giving each supplier a default account. This is also common practice.
    - **On this data it gives identical results:** each of the 60 suppliers uses exactly one description,
      and 17 of the 18 descriptions are shared by several suppliers.
    - We map by description because it states what was bought, and one table of 18 rows is easier to review
      than 60 supplier defaults.
    - Supplier names often do not fit their description (L00115 "Schmidt Systeme GmbH" only invoices
      "Bewirtung Kundentermin"). That is a property of the synthetic data, but it is why the name is not
      used.
  - Let a model classify. Rejected by D-005.
- **Low-confidence rows:**
  - Cloud hosting (AWS, Hetzner) fits neither "software licences" nor "rented equipment" well.
  - "Schulung + Reise" mixes training and travel, and the chart subset has accounts for neither.
  - The finance lead may prefer to add accounts, for example for travel, training or IT services.
- **Entertainment ("Bewirtung"):** normally only 70 % is deductible for income tax, and the rest is usually
  booked to a separate account. The chart subset has no such account.
  - **Proposed:** book 100 % to 6640 now, and leave the split to the tax advisor.
- **Approver:** finance lead for the table; tax advisor for the entertainment split.

---

## O-2 Input VAT

- **Proposed rule:** input VAT on supplier invoices is booked to 1406 Abziehbare Vorsteuer 19 %, as
  invoiced.
- **Evidence:** all 450 supplier invoices are in EUR at 19 %. There is no 7 % or 0 % supplier invoice, so no
  7 % input VAT account is needed.
- **Unresolved, for the tax advisor:** **the 25 "Kfz-Versicherung Transporter" invoices charge 19 % VAT.**
  Insurance premiums are normally exempt from VAT and carry insurance tax instead. If these invoices really
  contain VAT, deducting it may be wrong.
  - **Proposed:** book as invoiced, and list these 25 invoices for the tax advisor.
  - **Alternative:** book their VAT as part of the expense, not deducting it. That needs the tax advisor's
    confirmation first.
- **Approver:** finance lead; the tax advisor for the insurance invoices.

---

## O-3 VAT anomalies

**K00018 "Müller Metall GmbH": no country.**
- **Signals:** the VAT ID starts with DE, the IBAN starts with DE, and all 12 of its invoices charge
  German VAT (6 × 19 % in EUR, 5 × 19 % in USD, 1 × 7 %).
- **Proposed rule:** treat K00018 as a German customer, recorded as the finance lead's decision on issue
  `PARTNER_COUNTRY_MISSING`, not as an automatic fix. Book its invoices like other German sales.
- **Unresolved, for the tax advisor:** five invoices are in **USD with 19 % German VAT**. For VAT purposes,
  amounts in a foreign currency usually have to be converted with officially published rates. The export
  only contains daily reference rates (see O-5).

**K00043 "Wagner Handel e.K." (DE), VAT ID `DE12345`.**
- It is a domestic customer invoiced with German VAT (7 × 19 %, 2 × 7 %), so the customer's VAT ID does not
  affect these invoices.
- **Proposed:** book normally and keep the warning so the master data gets fixed.

**K00059 "Schneider Metall AG" (FR), VAT ID `n/a`.**
- It has 10 zero-rated invoices (6 in EUR, 4 in USD) and 1 credit note.
- A tax-free supply to another EU country normally requires the customer's valid VAT ID. Without one, the
  zero rate may not hold.
- **Proposed:** book as invoiced (4125), and list all of them for the tax advisor. **Highest-risk item in
  this document.**

**Approver:** finance lead (K00018 country); tax advisor (USD VAT conversion, K00059).

---

## O-4 1-cent rounding differences

- **Facts:** 24 invoices (after validation) have net + VAT ≠ gross, always by exactly 1 cent. VAT itself is
  always exactly the rate times net, in all 1,877 rows.
- **Evidence:** 20 of these invoices were paid exactly the **stated gross**; none were paid net + VAT;
  2 are unpaid; 2 were part-paid.
- **Proposed rule:**
  - Book the stated gross (to receivables or payables) and the stated VAT.
  - Book revenue or expense as gross − VAT, which differs from the stated net by 1 cent.
  - Record the difference on the journal line's rule note.
- **Alternatives:**
  - Book the stated net, and post the cent to a separate rounding account. Rejected for now: the chart
    subset has none, and the amount is immaterial.
  - Book gross = net + VAT. Rejected: the receivable would then differ from what the customer was billed and
    paid.
- **Consequence:** revenue and expenses differ from the sum of stated nets by at most 24 cents. The
  difference is traceable per invoice.
- **Approver:** finance lead.

---

## O-5 Foreign currency (USD)

**Facts:**
- 55 invoices are in USD (50 to EU customers at 0 %, 5 to K00018 at 19 %).
- 38 bank transactions are in USD, although the account is a EUR account. Every one of them references a
  USD invoice, and no EUR transaction does.
- Rates are quoted as USD per 1 EUR, and exist for weekdays only. Good Friday, Easter Monday and 1 May are
  missing too.
- 9 USD invoices and 14 USD payments fall on a day without a rate.

**Proposed rule:**
1. **Conversion:** EUR = USD ÷ rate, rounded half away from zero to the cent, in integer arithmetic.
2. **Invoices:** converted with the rate of the invoice date.
3. **Payments:** converted with the rate of the bank booking date.
4. **Days without a rate:** use the **last earlier** published rate, never a later one and never an
   average. If no earlier rate exists, the item is not booked and becomes an issue.
5. **Differences:** the difference between the invoice's EUR value and the payment's EUR value is an
   exchange-rate gain or loss.
   - This **needs two accounts the chart does not have** (SKR04 candidates 4840 / 6880, to be verified).
   - Until they are added, the difference stays open on the customer account and is flagged.

**Missing evidence:**
- **The statement does not show the EUR amount the bank actually credited.** The EUR value of each USD
  payment is therefore our estimate from the reference rate, not a fact.
- Before go-live, the finance lead should get the bank's actual EUR amounts, or confirm that the account is
  really a multi-currency account. Interpretation B: the account is multi-currency, and the USD amounts are
  held in USD.

**Alternatives:**
- Use the next later rate. Rejected: it would use information not available on the day.
- Use a monthly average. Possibly required for VAT on foreign-currency invoices (O-3); for the tax advisor.

**Approver:** finance lead (rules 1–5, accounts); tax advisor (VAT conversion).

---

## O-6 Credit notes and refunds

**Credit notes:**
- **Facts:** 40 credit notes (`Gutschrift`, total −560,940.33 €) with negative amounts. None refers to the
  invoice it credits; there is no field for that. None is referenced by any bank transaction.
- **Proposed rule:** book credit notes like invoices with negative amounts, using the same account mapping
  as O-1 (they reduce revenue and output VAT, or expenses and input VAT). They reduce the partner's open
  balance as a whole, **not** a specific invoice.
- **Consequence:** open items per customer are shown as a balance (invoices − credit notes − payments), not
  invoice by invoice for customers with credit notes.
- **Alternative:** allocate each credit note to an invoice by amount or date. Rejected: no evidence links
  them, so any allocation would be invented.

**Refunds ("Rückerstattung Gutschrift"):**
- **Facts:** 8 outgoing payments (57.16 € to 474.85 €), all without an IBAN.
  - Each payee name matches exactly one customer's name exactly.
  - Only one of those customers has a credit note (K00056, −20,487.84 €), and its amount does not match the
    refund (−474.85 €).
  - So **none of the refunds can be matched to a credit note.**
- **Proposed rule:** book each refund against the customer identified by exact name (debit 1200, credit
  1800), and raise one issue per refund for the finance lead to confirm. Never match by similar names.
- **Alternative:** book to the clearing account (O-9) until confirmed. More cautious, but the customer's
  balance would then hide the refund.
- **Approver:** finance lead.

---

## O-7 Corrections

**Which version counts** is settled for validation by D-025: the row marked `corrected`, which the bank
payments support. This section is about how corrections are **booked**.

**Corrections inside the first export (12 invoices).**
- Nothing has been booked before the first load, so there is nothing to correct.
- **Proposed rule:** book only the valid (corrected) version. The replaced version is never booked; it stays
  visible as the `INVOICE_CORRECTED` issue with both source rows.

**Corrections arriving with the delta (5 invoices).** The original version was already booked by the first
load.
- **Proposed rule (D-007):**
  - Reverse the original posting in full, with every line negated and linked to the original.
  - Book the corrected version as a new posting. Nothing is edited or deleted.
- **Posting date of the reversal and the new posting: 31.10.2026**, the date of the delta export.
  - The export contains no date on which the correction was made, so the export date is the earliest date on
    which we know of it.
  - **Alternative:** post on the original invoice date. That keeps the period of the invoice, but rewrites
    months for which VAT returns may already have been filed.
  - For VAT, a change of the taxable amount is normally reported in the period in which the change occurs.
    **To confirm with the tax advisor.**
- **Consequence:** 4 of the 5 customers had already paid the old, higher amount. After the correction they
  have a credit balance (see O-8).

**Approver:** finance lead (approach); tax advisor (posting period).

---

## O-8 Payment differences

**Matching:** a payment is matched to the invoice number(s) in its reference, after normalization (S2).

| Category | Payments | Proposed treatment |
|---|---|---|
| Exactly the invoice amount | 1,202 | Matched and settled |
| Several invoices, exactly their sum | 19 | Each invoice settled in full |
| Exactly half the invoice (±1 cent) | 55 | Matched; the other half stays **open** |
| 10.00 € **more** than the invoice | 18 | Matched; invoice settled; the 10.00 € is a **credit** on the customer account |
| Old amount of an invoice corrected downwards in the delta | 4 | Matched; the difference is a customer credit (O-7) |
| Half of the old amount of RE-2026-00098 (corrected in the delta) | 1 | Matched; the remaining balance stays open |

**Proposed rule:**
- **No tolerance and no automatic write-off.** Any difference stays visible as an open amount on the
  partner's account, and a payment-difference issue is raised for the finance lead.
- The finance lead decides per case or per category: refund, offset against the next invoice, write off,
  or book as income or expense. Each decision is recorded and its effect shown (S8).
- **A payment whose amount fits none of the referenced invoices** (none in this export) is matched to no
  invoice, and becomes an issue. No allocation is invented.
- **Several invoices in one payment, when the sum does not match** (none in this export): issue, no
  allocation.

**Missing evidence:** why 18 customers paid exactly 10.00 € too much (a fee? a reminder charge?) and why
55 paid exactly half (instalments?). Only the finance lead can know.

**Consequence:** the open-items list will show 55 half-open invoices and 22 payments that leave the customer
with a credit (18 × 10.00 €, 4 after a delta correction). Credit notes (O-6) can create further credit
balances. The exact number of customers in credit is a result of booking, reported in S7.

**Approver:** finance lead.

---

## O-9 Bank transactions without an invoice number

| Category | Count | Proposed treatment |
|---|---|---|
| "Kontoführung" (Sparkasse Nord, −3.24 € to −24.76 €, total −372.98 €) | 30 | Debit 6855 Nebenkosten des Geldverkehrs, credit 1800. No VAT (bank fees are normally VAT-exempt) |
| "Rechnung" from unknown payers (61.68 € to 867.19 €, total +14,457.20 €) | 25 | Debit 1800, credit a **clearing account** (to add). One issue each |
| "Rückerstattung Gutschrift" | 8 | See O-6 |

**The 25 unknown payments:**
- No IBAN is in the partner list, and no name equals a partner's name.
- Names like "Meyer Service" or "Groß Bau" resemble existing companies ("Groß Bau GmbH & Co. KG"), but are
  not the same.
- **Proposed:** never assign them by name similarity. A similar name may be shown as a hint in the issue;
  assigning the payment is the finance lead's decision.
- **Alternative:** leave them unbooked. Rejected: the bank account in the books would then not match the
  statement.

**Missing evidence:** the statement has no opening or closing balance. We can show that every transaction
is booked or listed, but we cannot prove the balance against the bank.

**Approver:** finance lead, including choosing the clearing account.

---

## O-10 Duplicate partner and IBAN checks

**K00161 "Hoffmann Service GmbH " and K00004 "Hoffmann Service GmbH".**
- **Facts:**
  - They have the same VAT ID, IBAN, e-mail, contact person and city.
  - K00161 differs only by a trailing space in the name and by its creation date (02.02.2026).
  - K00161 has no invoices.
  - 11 payments come from the shared IBAN, and all of them reference K00004's invoices.
- **Proposed rule:** do not merge automatically. Payments are matched by invoice number, so the duplicate has
  **no effect on any booking**. If the finance lead confirms they are the same company, a merge decision
  records K00161 as an alias of K00004.
- **Approver:** finance lead.

**IBAN validation.**
- 160 of 161 IBANs in the partner file fail the official checksum. The data is synthetic.
- **Proposed rule:** check the shape only (D-027), and never reject on checksum. For real data, the
  checksum check should be switched on.
- **Approver:** engineering owner.

---

## O-11 Foreign VAT IDs

| Country | Customers | Zero-rated invoices | VAT ID shape vs. official format |
|---|---|---|---|
| AT | 7 | 84 | matches (ATU + 8 digits) |
| DK | 1 | 12 | matches (DK + 8 digits) |
| FR | 4 (one is `n/a`) | 41 | 9 digits after FR; officially 2 characters + 9 digits |
| NL | 2 | 20 | no "B01" suffix |
| PL | 2 | 30 | 9 digits; officially 10 |

- **Proposed rule:** book zero-rated EU sales as invoiced (4125). Keep a warning on every customer whose VAT
  ID is missing or implausible. Customers with IDs that only fail the official format are listed for the
  tax advisor.
- **What would settle it:** checking the IDs against the EU's VIES service. That sends customer data to an
  external service, so it needs the customer's consent (D-005). Not done.
- **Approver:** tax advisor.

---

## Approval

To approve, the approver states "approved" or a change for each rule (R-0, O-1 to O-11). Each approval is
recorded in the decision log as an accepted decision with date and approver. Booking (S5) implements only
approved rules. A rule that is still open blocks the items listed in the overview table and nothing else.
