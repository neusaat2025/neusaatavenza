import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

/// Build and share a CSV.
///
/// Web offers "Export CSV" on both sample tabs and mobile offered nothing, so a
/// manager reviewing distribution in the field had to go back to a desk to get
/// a copy of what they were already looking at.
///
/// On a phone "export" means the share sheet — there is no download folder a
/// user reliably finds — so the file is written to the app's temp directory and
/// handed to whatever the rep picks: email, WhatsApp, Drive.

/// Escape one field for RFC 4180.
///
/// Quoting is not optional here: product names contain commas, and a rep's
/// note can contain a newline or a quote. Without this the file silently gains
/// columns and the row count stops matching.
String csvField(Object? value) {
  final text = value?.toString() ?? '';
  final needsQuotes =
      text.contains(',') || text.contains('"') || text.contains('\n') || text.contains('\r');
  if (!needsQuotes) return text;
  return '"${text.replaceAll('"', '""')}"';
}

/// Rows to CSV text, header included.
///
/// Uses CRLF: Excel on Windows — which is what these reports are opened in —
/// treats a bare LF as one long line.
String buildCsv(List<List<Object?>> rows) =>
    rows.map((row) => row.map(csvField).join(',')).join('\r\n');

/// Write [rows] to a temp file and open the share sheet.
///
/// Returns false when there is nothing to share, so the caller can say so
/// rather than opening an empty sheet.
Future<bool> shareCsv({
  required String filename,
  required List<List<Object?>> rows,
  String? subject,
}) async {
  // The header alone is not a report.
  if (rows.length < 2) return false;
  final directory = await getTemporaryDirectory();
  final file = File('${directory.path}/$filename');
  await file.writeAsString(buildCsv(rows), flush: true);
  await SharePlus.instance.share(
    ShareParams(
      files: [XFile(file.path, mimeType: 'text/csv')],
      subject: subject ?? filename,
    ),
  );
  return true;
}
