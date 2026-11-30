/**
 * Pure mappers from parsed records (src/parse) to staging rows. Each staging row carries the id of
 * the source row it came from; nothing is derived or corrected here.
 */
import type { Prisma } from "../generated/prisma/client.js";
import type {
  AccountRecord,
  BankTransactionRecord,
  FxRateRecord,
  InvoiceRecord,
  PartnerRecord,
} from "../parse/records.js";

/** "2026-03-17" -> a Date at UTC midnight, which Prisma stores unchanged in a DATE column. */
export function isoDay(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export function partnerRow(r: PartnerRecord, sourceRowId: bigint): Prisma.StgPartnerCreateManyInput {
  return {
    sourceRowId,
    partnerNo: r.partnerNo,
    name: r.name,
    nameWasTrimmed: r.nameWasTrimmed,
    type: r.type,
    country: r.country,
    vatId: r.vatId,
    iban: r.iban,
    email: r.email,
    contactPerson: r.contactPerson,
    city: r.city,
    createdDate: isoDay(r.createdDate),
  };
}

export function invoiceRow(r: InvoiceRecord, sourceRowId: bigint): Prisma.StgInvoiceCreateManyInput {
  return {
    sourceRowId,
    invoiceNo: r.invoiceNo,
    partnerNo: r.partnerNo,
    invoiceDate: isoDay(r.invoiceDate),
    invoiceDateFormat: r.invoiceDateFormat,
    dueDate: isoDay(r.dueDate),
    currency: r.currency,
    netCents: BigInt(r.netCents),
    vatRatePercent: r.vatRatePercent,
    vatCents: BigInt(r.vatCents),
    grossCents: BigInt(r.grossCents),
    kind: r.kind,
    description: r.description,
    status: r.status,
  };
}

export function bankTransactionRow(r: BankTransactionRecord, sourceRowId: bigint): Prisma.StgBankTransactionCreateManyInput {
  return {
    sourceRowId,
    transactionId: r.transactionId,
    bookingDate: isoDay(r.bookingDate),
    valueDate: isoDay(r.valueDate),
    amountCents: BigInt(r.amountCents),
    currency: r.currency,
    counterpartyName: r.counterpartyName,
    counterpartyIban: r.counterpartyIban,
    reference: r.reference,
  };
}

export function fxRateRow(r: FxRateRecord, sourceRowId: bigint): Prisma.StgFxRateCreateManyInput {
  return { sourceRowId, date: isoDay(r.date), currency: r.currency, ratePerEurScaled: BigInt(r.ratePerEurScaled) };
}

export function accountRow(r: AccountRecord, sourceRowId: bigint): Prisma.StgAccountCreateManyInput {
  return { sourceRowId, account: r.account, name: r.name, type: r.type };
}
