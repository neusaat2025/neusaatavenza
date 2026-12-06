-- D3: Doctor birthday / anniversary reminders
ALTER TABLE "Doctor" ADD COLUMN "dateOfBirth" TIMESTAMP(3);
ALTER TABLE "Doctor" ADD COLUMN "anniversary" TIMESTAMP(3);

-- D4: Joint working / co-visit accompaniment
ALTER TABLE "Visit" ADD COLUMN "accompaniedById" TEXT;

-- AddForeignKey
ALTER TABLE "Visit" ADD CONSTRAINT "Visit_accompaniedById_fkey" FOREIGN KEY ("accompaniedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex (lookups for "who joined whom")
CREATE INDEX "Visit_accompaniedById_idx" ON "Visit"("accompaniedById");
