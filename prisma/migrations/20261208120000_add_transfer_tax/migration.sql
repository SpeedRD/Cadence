-- Banco Popular's weekly tax on outgoing transfers (src/lib/transfer-tax.ts).
-- Additive only, every column with a default or nullable, so the code before
-- this deploy keeps reading and writing rows as it does: the tax is off on
-- every account until the user turns it on, and no row is marked taxed.

-- The per-account setting and posting's weekly cursor.
ALTER TABLE "Account" ADD COLUMN "transferTaxEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Account" ADD COLUMN "transferTaxRate" DECIMAL(6,4) NOT NULL DEFAULT 0.2;
ALTER TABLE "Account" ADD COLUMN "transferTaxCategoryId" TEXT;
ALTER TABLE "Account" ADD COLUMN "transferTaxDescription" TEXT NOT NULL DEFAULT 'Pago Impuesto 0.20 DGII';
ALTER TABLE "Account" ADD COLUMN "transferTaxNextWindow" DATE;

ALTER TABLE "Account" ADD CONSTRAINT "Account_transferTaxCategoryId_fkey"
  FOREIGN KEY ("transferTaxCategoryId") REFERENCES "Category"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Which outgoing transfers the tax applies to.
ALTER TABLE "Transaction" ADD COLUMN "isTaxedTransfer" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "RecurringItem" ADD COLUMN "isTaxedTransfer" BOOLEAN NOT NULL DEFAULT false;
