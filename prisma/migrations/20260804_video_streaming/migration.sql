-- Adaptive bitrate streaming: track Cloudinary eager HLS/DASH status on video blocks

ALTER TABLE `LessonBlock`
  ADD COLUMN `streamingStatus` ENUM('NONE', 'PENDING', 'READY', 'FAILED') NOT NULL DEFAULT 'NONE',
  ADD COLUMN `streamingResult` TEXT NULL,
  ADD COLUMN `streamingReadyAt` DATETIME(3) NULL;

CREATE INDEX `LessonBlock_mediaPublicId_idx` ON `LessonBlock`(`mediaPublicId`);
CREATE INDEX `LessonBlock_streamingStatus_idx` ON `LessonBlock`(`streamingStatus`);
