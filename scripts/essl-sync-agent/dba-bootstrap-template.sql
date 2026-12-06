/*
  For a database administrator. Replace every REPLACE_ value and review it before
  running. It creates one view, and an account that can only read that view.

  - SourceRecordId must never change for a row, and never be reused.
  - Direction matters for night shifts: without it, those days go to HR to check.
  - SourceUpdatedAt may be NULL if the source has no "last changed" time.
*/
USE [REPLACE_WITH_DATABASE];
GO
CREATE VIEW dbo.NeusaatEsslAttendanceExport AS
SELECT
  CAST([REPLACE_SOURCE_ID] AS nvarchar(200)) AS SourceRecordId,
  CAST([REPLACE_DEVICE_USER_CODE] AS nvarchar(100)) AS DeviceUserCode,
  [REPLACE_PUNCH_TIME] AS PunchTime,
  CAST([REPLACE_DIRECTION] AS nvarchar(20)) AS Direction,
  CAST([REPLACE_DEVICE_ID] AS nvarchar(100)) AS DeviceId,
  CAST([REPLACE_VERIFY_MODE] AS nvarchar(50)) AS VerifyMode,
  [REPLACE_UPDATED_AT] AS SourceUpdatedAt
FROM dbo.[REPLACE_VENDOR_APPROVED_SOURCE];
GO
CREATE LOGIN [REPLACE_COMPUTER\svc_neusaat_essl] FROM WINDOWS;
CREATE USER [REPLACE_COMPUTER\svc_neusaat_essl] FOR LOGIN [REPLACE_COMPUTER\svc_neusaat_essl];
GRANT SELECT ON dbo.NeusaatEsslAttendanceExport TO [REPLACE_COMPUTER\svc_neusaat_essl];
DENY INSERT, UPDATE, DELETE ON dbo.NeusaatEsslAttendanceExport TO [REPLACE_COMPUTER\svc_neusaat_essl];
GO
