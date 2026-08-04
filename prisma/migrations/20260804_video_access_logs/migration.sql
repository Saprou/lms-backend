-- Secure video delivery: store Cloudinary public_id + access audit logs

ALTER TABLE `LessonBlock`
  ADD COLUMN `mediaPublicId` VARCHAR(191) NULL;

CREATE TABLE `VideoAccessLog` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `lessonId` VARCHAR(191) NOT NULL,
  `courseId` VARCHAR(191) NOT NULL,
  `blockId` VARCHAR(191) NULL,
  `ipAddress` VARCHAR(191) NOT NULL,
  `userAgent` TEXT NULL,
  `suspicious` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE INDEX `VideoAccessLog_userId_createdAt_idx` ON `VideoAccessLog`(`userId`, `createdAt`);
CREATE INDEX `VideoAccessLog_courseId_createdAt_idx` ON `VideoAccessLog`(`courseId`, `createdAt`);
CREATE INDEX `VideoAccessLog_lessonId_createdAt_idx` ON `VideoAccessLog`(`lessonId`, `createdAt`);
CREATE INDEX `VideoAccessLog_suspicious_createdAt_idx` ON `VideoAccessLog`(`suspicious`, `createdAt`);
CREATE INDEX `VideoAccessLog_ipAddress_createdAt_idx` ON `VideoAccessLog`(`ipAddress`, `createdAt`);

ALTER TABLE `VideoAccessLog`
  ADD CONSTRAINT `VideoAccessLog_userId_fkey`
  FOREIGN KEY (`userId`) REFERENCES `User`(`id`)
  ON DELETE CASCADE ON UPDATE CASCADE;
