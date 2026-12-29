-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "firstInvoiceSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "JobAssignment" ADD COLUMN     "addedByBraider" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CustomCharge" ADD COLUMN     "isFollowUp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "paidAt" TIMESTAMP(3);

-- Existing invoices: the last send is the only date on record, so the 14 days count from there.
UPDATE "Job" SET "firstInvoiceSentAt" = "invoiceSentAt" WHERE "invoiceSentAt" IS NOT NULL;

-- Expenses used to be paid together with their horse, so carry that payment date over.
UPDATE "CustomCharge" AS c SET "paidAt" = a."paidAt" FROM "JobAssignment" AS a WHERE c."assignmentId" = a."id" AND a."paidAt" IS NOT NULL;
