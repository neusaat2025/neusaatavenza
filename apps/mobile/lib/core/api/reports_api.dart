import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import 'dio_client.dart';

/// Reports, driven by the server's catalogue.
///
/// This file used to hold a hand-written `enum ReportType` with five values,
/// duplicating a list that also lived in the API route and again in the web
/// client. Adding one report meant three edits in three languages, which is why
/// the section stalled at five while the schema grew to ninety tables.
///
/// `GET /reports/catalogue` is the contract now. It returns only the reports the
/// signed-in user may run — for a rep, only the ones scoped to their own data —
/// so this client needs no role logic of its own.

enum ReportFormat { xlsx, pdf }

extension ReportFormatX on ReportFormat {
  String get wire => name;

  String get label => switch (this) {
        ReportFormat.xlsx => 'Excel',
        ReportFormat.pdf => 'PDF',
      };

  String get mimeType => switch (this) {
        ReportFormat.xlsx =>
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ReportFormat.pdf => 'application/pdf',
      };

  static ReportFormat parse(String value) =>
      value == 'pdf' ? ReportFormat.pdf : ReportFormat.xlsx;
}

/// One report as the catalogue describes it.
class ReportEntry {
  const ReportEntry({
    required this.id,
    required this.name,
    required this.description,
    required this.category,
    required this.categoryLabel,
    required this.keywords,
    required this.formats,
    required this.defaultFormat,
    required this.filters,
    required this.heavy,
    required this.statusOptions,
  });

  final String id;
  final String name;
  final String description;
  final String category;
  final String categoryLabel;

  /// Abbreviations and older names — "TP vs DCR", "TA DA", "POB", "RCPA".
  /// Search reads these, because they are what a manager actually types.
  final List<String> keywords;

  final List<ReportFormat> formats;
  final ReportFormat defaultFormat;

  /// Which filter controls this report takes. The sheet renders them from this,
  /// so no report ships its own filter UI.
  final List<String> filters;

  /// Builds on the queue rather than streaming back in the request.
  final bool heavy;
  final List<Map<String, String>> statusOptions;

  factory ReportEntry.fromJson(Map<String, dynamic> json) => ReportEntry(
        id: json['id'] as String,
        name: json['name'] as String,
        description: (json['description'] as String?) ?? '',
        category: (json['category'] as String?) ?? 'activity',
        categoryLabel: (json['categoryLabel'] as String?) ?? 'Reports',
        keywords: ((json['keywords'] as List<dynamic>?) ?? const [])
            .map((k) => k.toString())
            .toList(),
        formats: ((json['formats'] as List<dynamic>?) ?? const ['xlsx'])
            .map((f) => ReportFormatX.parse(f.toString()))
            .toList(),
        defaultFormat:
            ReportFormatX.parse((json['defaultFormat'] as String?) ?? 'xlsx'),
        filters: ((json['filters'] as List<dynamic>?) ?? const [])
            .map((f) => f.toString())
            .toList(),
        heavy: (json['heavy'] as bool?) ?? false,
        statusOptions: ((json['statusOptions'] as List<dynamic>?) ?? const [])
            .whereType<Map>()
            .map((value) => value
                .map((key, item) => MapEntry(key.toString(), item.toString())))
            .toList(),
      );

  /// Whether this report matches a search term.
  ///
  /// Keywords are part of the match on purpose: a rep searching "TA DA" will not
  /// find "Expense Statement" by name alone.
  bool matches(String query) {
    final q = query.trim().toLowerCase();
    if (q.isEmpty) return true;
    if (name.toLowerCase().contains(q)) return true;
    if (description.toLowerCase().contains(q)) return true;
    return keywords.any((k) => k.toLowerCase().contains(q));
  }
}

class ReportCategory {
  const ReportCategory({required this.id, required this.label});
  final String id;
  final String label;

  factory ReportCategory.fromJson(Map<String, dynamic> json) =>
      ReportCategory(id: json['id'] as String, label: json['label'] as String);
}

class ReportCatalogue {
  const ReportCatalogue({required this.categories, required this.reports});
  final List<ReportCategory> categories;
  final List<ReportEntry> reports;

  /// Categories that actually have a report in them, in server order.
  ///
  /// A chip with nothing behind it reads as a broken screen rather than an
  /// unbuilt section, and which categories are populated depends on the caller's
  /// role.
  List<ReportCategory> get populatedCategories =>
      categories.where((c) => reports.any((r) => r.category == c.id)).toList();
}

/// A queued report and where it has got to.
class ReportJob {
  const ReportJob({
    required this.id,
    required this.name,
    required this.status,
    required this.ready,
    required this.rowCount,
    required this.error,
    required this.createdAt,
  });

  final String id;
  final String name;
  final String status;
  final bool ready;
  final int? rowCount;
  final String? error;
  final DateTime createdAt;

  bool get isBuilding => status == 'generating';

  factory ReportJob.fromJson(Map<String, dynamic> json) => ReportJob(
        id: json['id'] as String,
        name: (json['name'] as String?) ?? 'Report',
        status: (json['status'] as String?) ?? 'generating',
        ready: (json['ready'] as bool?) ?? false,
        rowCount: json['rowCount'] as int?,
        error: json['error'] as String?,
        createdAt: DateTime.tryParse((json['createdAt'] as String?) ?? '')
                ?.toLocal() ??
            DateTime.now(),
      );
}

class ReportFilterOption {
  const ReportFilterOption({required this.value, required this.label});

  final String value;
  final String label;
}

/// Filter values chosen in the sheet.
class ReportFilterValues {
  const ReportFilterValues({
    this.month,
    this.from,
    this.to,
    this.status,
    this.productIds,
    this.batchIds,
    this.movementTypes,
    this.locationTypes,
    this.exceptionState,
  });

  /// `YYYY-MM`.
  final String? month;
  final DateTime? from;
  final DateTime? to;
  final String? status;
  final List<String>? productIds;
  final List<String>? batchIds;
  final List<String>? movementTypes;
  final List<String>? locationTypes;
  final String? exceptionState;

  Map<String, dynamic> toQuery() => {
        if (month != null) 'month': month,
        if (from != null) 'from': _isoDate(from!),
        if (to != null) 'to': _isoDate(to!),
        if (status != null) 'status': status,
        if (productIds?.isNotEmpty ?? false)
          'productIds': productIds!.join(','),
        if (batchIds?.isNotEmpty ?? false) 'batchIds': batchIds!.join(','),
        if (movementTypes?.isNotEmpty ?? false)
          'movementTypes': movementTypes!.join(','),
        if (locationTypes?.isNotEmpty ?? false)
          'locationTypes': locationTypes!.join(','),
        if (exceptionState != null) 'exceptionState': exceptionState,
      };
}

/// `YYYY-MM-DD` from the local date the rep picked.
///
/// Deliberately not `toIso8601String()`: that carries the local time of day, so
/// a report requested at 23:30 could land on the following UTC day and silently
/// shift the whole window by one.
String _isoDate(DateTime d) => '${d.year.toString().padLeft(4, '0')}-'
    '${d.month.toString().padLeft(2, '0')}-'
    '${d.day.toString().padLeft(2, '0')}';

class ReportError implements Exception {
  const ReportError(this.message);
  final String message;
  @override
  String toString() => message;
}

class ReportsApi {
  ReportsApi(this._dio);
  final Dio _dio;

  Future<ReportCatalogue> catalogue({String workspace = 'standard'}) async {
    try {
      final res = await _dio.get<dynamic>('/reports/catalogue',
          queryParameters: {
            if (workspace != 'standard') 'workspace': workspace
          });
      final data = (res.data as Map<String, dynamic>?) ?? const {};
      return ReportCatalogue(
        categories: ((data['categories'] as List<dynamic>?) ?? const [])
            .map((c) => ReportCategory.fromJson(c as Map<String, dynamic>))
            .toList(),
        reports: ((data['reports'] as List<dynamic>?) ?? const [])
            .map((r) => ReportEntry.fromJson(r as Map<String, dynamic>))
            .toList(),
      );
    } on DioException catch (e) {
      throw ReportError(_reason(e));
    }
  }

  Future<List<ReportJob>> jobs({String workspace = 'standard'}) async {
    try {
      final res = await _dio.get<dynamic>('/reports/jobs', queryParameters: {
        if (workspace != 'standard') 'workspace': workspace
      });
      return ((res.data as List<dynamic>?) ?? const [])
          .map((j) => ReportJob.fromJson(j as Map<String, dynamic>))
          .toList();
    } on DioException catch (e) {
      throw ReportError(_reason(e));
    }
  }

  Future<List<ReportFilterOption>> products() async {
    try {
      final res = await _dio.get<dynamic>('/inventory/company');
      final data = res.data is Map
          ? Map<String, dynamic>.from(res.data as Map)
          : const <String, dynamic>{};
      return ((data['items'] as List<dynamic>?) ?? const [])
          .whereType<Map>()
          .map((item) {
            final row = Map<String, dynamic>.from(item);
            return ReportFilterOption(
              value: row['id']?.toString() ?? '',
              label: row['name']?.toString() ?? 'Product',
            );
          })
          .where((item) => item.value.isNotEmpty)
          .toList();
    } on DioException catch (e) {
      throw ReportError(_reason(e));
    }
  }

  Future<List<ReportFilterOption>> batches({String? productId}) async {
    try {
      final res = await _dio.get<dynamic>(
        '/batches',
        queryParameters: {
          'limit': 200,
          if (productId != null) 'productId': productId,
        },
      );
      final data = res.data is Map
          ? Map<String, dynamic>.from(res.data as Map)
          : const <String, dynamic>{};
      return ((data['items'] as List<dynamic>?) ?? const [])
          .whereType<Map>()
          .map((item) {
            final row = Map<String, dynamic>.from(item);
            final product = row['product'] is Map
                ? Map<String, dynamic>.from(row['product'] as Map)
                : const <String, dynamic>{};
            final batch = row['batchNo']?.toString() ?? 'Batch';
            final productName = product['name']?.toString();
            return ReportFilterOption(
              value: row['id']?.toString() ?? '',
              label: productName == null ? batch : '$productName · $batch',
            );
          })
          .where((item) => item.value.isNotEmpty)
          .toList();
    } on DioException catch (e) {
      throw ReportError(_reason(e));
    }
  }

  /// Queue a heavy report. The rep watches for it under Downloads.
  Future<void> queue(
    ReportEntry report,
    ReportFormat format,
    ReportFilterValues filters, {
    String workspace = 'standard',
  }) async {
    try {
      await _dio.post<dynamic>(
        '/reports/jobs',
        queryParameters: {
          'id': report.id,
          'format': format.wire,
          ...filters.toQuery(),
          if (workspace != 'standard') 'workspace': workspace
        },
      );
    } on DioException catch (e) {
      throw ReportError(_reason(e));
    }
  }

  /// Build a report and hand the file to the share sheet.
  ///
  /// On a phone "download" means the share sheet — there is no downloads folder
  /// a rep reliably finds — so the bytes go to the app's temp directory and then
  /// to whatever they pick: email, WhatsApp, Drive.
  ///
  /// `open_filex` is deliberately not used here: it was removed from the project
  /// because it forces a Play Photo/Video permission declaration.
  Future<void> downloadAndShare(
    ReportEntry report,
    ReportFormat format,
    ReportFilterValues filters, {
    String workspace = 'standard',
  }) async {
    await _fetchAndShare(
      path: '/reports/run',
      query: {
        'id': report.id,
        'format': format.wire,
        ...filters.toQuery(),
        if (workspace != 'standard') 'workspace': workspace
      },
      filename: '${_slug(report.name)}.${format.wire}',
      mimeType: format.mimeType,
      subject: report.name,
    );
  }

  /// Fetch a finished queued report and share it.
  Future<void> shareJob(ReportJob job, {String workspace = 'standard'}) async {
    await _fetchAndShare(
      path: '/reports/jobs/${job.id}/download',
      query: {if (workspace != 'standard') 'workspace': workspace},
      // The server sets the real filename in `content-disposition`; this is only
      // the fallback for the local temp file.
      filename: '${_slug(job.name)}.xlsx',
      mimeType: ReportFormat.xlsx.mimeType,
      subject: job.name,
    );
  }

  Future<void> _fetchAndShare({
    required String path,
    required Map<String, dynamic> query,
    required String filename,
    required String mimeType,
    required String subject,
  }) async {
    try {
      final response = await _dio.get<List<int>>(
        path,
        queryParameters: query,
        options: Options(responseType: ResponseType.bytes),
      );

      final bytes = response.data;
      if (bytes == null || bytes.isEmpty) {
        throw const ReportError(
            'The report came back empty. Try a different period.');
      }

      // The server names the file; fall back to the report name if the header is
      // missing so the rep never shares something called "download".
      final disposition = response.headers.value('content-disposition') ?? '';
      final match = RegExp('filename="?([^"]+)"?').firstMatch(disposition);
      final name = match?.group(1) ?? filename;

      final directory = await getTemporaryDirectory();
      final file = File('${directory.path}/$name');
      await file.writeAsBytes(bytes, flush: true);

      await SharePlus.instance.share(
        ShareParams(
          files: [XFile(file.path, mimeType: mimeType)],
          subject: subject,
        ),
      );
    } on DioException catch (e) {
      throw ReportError(_reason(e));
    }
  }

  static String _slug(String name) => name
      .toLowerCase()
      .replaceAll(RegExp('[^a-z0-9]+'), '-')
      .replaceAll(RegExp(r'^-|-$'), '');

  static String _reason(DioException e) {
    final status = e.response?.statusCode;
    if (status == 403) {
      return 'You do not have access to that report.';
    }
    if (status == 400) {
      return 'That period was rejected. Check the dates and try again.';
    }
    if (status == 409) {
      return 'That report is not ready yet.';
    }
    // A bytes-response error body arrives as bytes too, so there is rarely a
    // readable message to surface — say something useful rather than echoing a
    // byte array.
    return 'Could not build the report. Check your connection and try again.';
  }
}

final reportsApiProvider =
    Provider<ReportsApi>((ref) => ReportsApi(ref.watch(apiClientProvider)));

/// The catalogue, fetched once per session.
final reportCatalogueProvider = FutureProvider<ReportCatalogue>(
  (ref) => ref.watch(reportsApiProvider).catalogue(),
);

/// Queued jobs. Invalidated after queueing, and refreshed by pull-to-refresh.
final reportJobsProvider = FutureProvider.autoDispose<List<ReportJob>>(
  (ref) => ref.watch(reportsApiProvider).jobs(),
);

final warehouseReportCatalogueProvider = FutureProvider<ReportCatalogue>(
  (ref) => ref.watch(reportsApiProvider).catalogue(workspace: 'warehouse'),
);

final warehouseReportJobsProvider = FutureProvider.autoDispose<List<ReportJob>>(
  (ref) => ref.watch(reportsApiProvider).jobs(workspace: 'warehouse'),
);
