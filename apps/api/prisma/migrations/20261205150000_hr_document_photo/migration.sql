-- The passport-size photo, kept as an employee document (HRMS passport_photo_path).
ALTER TYPE "HrDocumentCategory" ADD VALUE IF NOT EXISTS 'photo';
