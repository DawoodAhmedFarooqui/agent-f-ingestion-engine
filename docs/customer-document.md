# Customer document

*Written before building. It describes the product we intend to deliver to Nordlicht Werkzeuge GmbH, not
a finished one. Reader: Nordlicht's finance lead; second reader: their tax advisor.*

---

## Nordlicht's books arrive in the new system, and every number can be traced back to its source

**Berlin.** Nordlicht Werkzeuge GmbH is moving from its old accounting system to a new one. The finance
lead hands over the export from the old system and runs one command. A few minutes later they have their
2026 books in the new system: every outgoing and incoming invoice, every credit note and every bank
payment, booked to Nordlicht's chart of accounts (SKR04), together with the open items: which customers
still owe money and which suppliers are still waiting to be paid.

Migrations like this usually take weeks. The company sees little until the end, and then has to trust a
result it cannot check. Here the finance lead sees right away what loaded, what did not and why, and which
points the system was unsure about. Only the questions that are genuinely theirs to answer come to them:
for example a payment that does not match any invoice, or a customer who appears twice in the old system.
They answer those questions, and they see what each answer changed in the books.

Every booked amount links back to the file and line in the export it came from, and to the rule that
booked it. When the tax advisor asks "where does this number come from?", the answer is a link to the
source row, not "the system decided".

> "I don't need the migration to be magic. I need to be able to explain every number in it to our tax
> advisor." *(Illustrative quote, finance lead, Nordlicht Werkzeuge GmbH)*

**How it works**

1. **Load.** The export files are read exactly as delivered. Nothing is cleaned or changed by hand first.
2. **Check and book.** The system checks the data, sets aside duplicates and corrected versions, books
   invoices and payments using written-down rules, and matches bank payments to invoices.
3. **Review and decide.** The finance lead sees a summary, the open items and a short list of questions.
   Each answer is recorded with who made it and when.

---

## Frequently asked questions

**Where does a number come from?**
Every posting records the export file, the line number in that file, and the rule that produced it. You can
follow any balance down to the individual rows in the export.

**What did not load, and why?**
Every row that was set aside (for example an exact duplicate, or an older version of an invoice that was
later corrected) appears in a list with the reason. Nothing is dropped silently.

**What was the system unsure about, and what do I have to decide?**
Anything the rules cannot settle becomes an open question: a payment without an invoice number, a payment
that differs from the invoice amount, a customer who appears twice. You decide; the system shows what your
decision changed. A decision can be withdrawn later, and the bookings it caused are reversed.

**What happens when next month's export arrives?**
Load it the same way. Rows already loaded are recognised and not booked twice. If an invoice has been
corrected since, the original posting is reversed and the corrected one is booked. Postings are never
edited in place, so the history of every change stays visible.

**How are USD invoices and payments converted to euros?**
At the daily reference rate in the export. On days without a rate (weekends, public holidays) the exact
rule is still being agreed and will be written down before anything is booked. Exchange differences between
invoice and payment are shown separately.

**What happens with partial payments, overpayments and payments that differ slightly?**
They are matched to the invoice and the remaining difference stays visible as an open amount. How small
differences and overpayments are booked is one of the rules we will agree with you before they are applied.

**What if something goes wrong halfway?**
A load either completes or leaves the books exactly as they were. You see which step failed and why. You
never get half a load booked.

**Who can see my data? Does an AI model read it?**
The system is designed to run on a machine you control, and it does not call any AI model while it runs:
every booking comes from a written rule, not from a model. During development the export was shared with
an AI coding assistant to help analyse the data; this is documented in the project's decision and agent
logs.

**What can I give my tax advisor?**
The booked journal with a source reference on every line, the open items, a list of everything that was set
aside or decided, and the written booking rules.

---

## What this first version does not do

- No export to DATEV or other accounting software.
- No user accounts or access control; it assumes one trusted user.
- No live bank connection; it works from the exported bank statement.
- No certification or compliance claims. It aims for immutable postings, traceability and an audit trail.
