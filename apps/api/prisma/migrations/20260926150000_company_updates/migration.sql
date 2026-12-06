ALTER TABLE "Announcement"
 ADD COLUMN "category" TEXT NOT NULL DEFAULT 'announcement',
 ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "publicationRevision" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "publishedAt" TIMESTAMP(3),
 ADD COLUMN "expiresAt" TIMESTAMP(3),
 ADD COLUMN "archivedAt" TIMESTAMP(3),
 ADD COLUMN "commentsEnabled" BOOLEAN NOT NULL DEFAULT true;
UPDATE "Announcement" SET "publicationRevision" = 1, "publishedAt" = "createdAt";
CREATE TABLE "AnnouncementAttachment" (
 "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "uploadedBy" TEXT NOT NULL, "announcementId" TEXT REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "filename" TEXT NOT NULL, "contentType" TEXT NOT NULL, "kind" TEXT NOT NULL, "size" INTEGER NOT NULL,
 "storageKey" TEXT NOT NULL UNIQUE, "position" INTEGER NOT NULL DEFAULT 0, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "AnnouncementAttachment_tenantId_announcementId_idx" ON "AnnouncementAttachment"("tenantId", "announcementId");
CREATE TABLE "AnnouncementRead" (
 "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "announcementId" TEXT NOT NULL REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE, "revision" INTEGER NOT NULL,
 "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE("announcementId", "userId"));
CREATE INDEX "AnnouncementRead_tenantId_userId_idx" ON "AnnouncementRead"("tenantId", "userId");
CREATE TABLE "AnnouncementLike" (
 "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "announcementId" TEXT NOT NULL REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE("announcementId", "userId"));
CREATE TABLE "AnnouncementComment" (
 "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "announcementId" TEXT NOT NULL REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "userId" TEXT NOT NULL, "authorName" TEXT NOT NULL, "body" TEXT NOT NULL, "mutationId" TEXT NOT NULL,
 "deletedAt" TIMESTAMP(3), "deletedBy" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL, UNIQUE("tenantId", "userId", "mutationId"));
CREATE INDEX "AnnouncementComment_announcementId_createdAt_id_idx" ON "AnnouncementComment"("announcementId", "createdAt", "id");
CREATE TABLE "AnnouncementPublication" (
 "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "announcementId" TEXT NOT NULL REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
 "revision" INTEGER NOT NULL, "actorId" TEXT NOT NULL, "mutationId" TEXT NOT NULL,
 "audience" "AnnouncementAudience" NOT NULL, "title" TEXT NOT NULL, "body" TEXT NOT NULL,
 "cursor" TEXT, "completedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE("announcementId", "revision"), UNIQUE("tenantId", "actorId", "mutationId"));
CREATE INDEX "AnnouncementPublication_completedAt_createdAt_idx" ON "AnnouncementPublication"("completedAt", "createdAt");
