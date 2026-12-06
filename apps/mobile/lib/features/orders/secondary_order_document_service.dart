import 'dart:async';
import 'dart:io';
import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

enum SecondaryOrderDocumentAction { download, share }

String secondaryOrderDocumentFilename({required String base, required DateTime generatedAt,
  required String format, int page = 1, int pageCount = 1}) {
  String two(int n) => n.toString().padLeft(2, '0');
  String three(int n) => n.toString().padLeft(3, '0');
  final stamp = '${generatedAt.year}${two(generatedAt.month)}${two(generatedAt.day)}-'
      '${two(generatedAt.hour)}${two(generatedAt.minute)}${two(generatedAt.second)}${three(generatedAt.millisecond)}';
  final pagePart = format == 'png' ? '-p$page-of-$pageCount' : '';
  return '$base-$stamp$pagePart.$format';
}

class SecondaryOrderDocumentResult {
  const SecondaryOrderDocumentResult({required this.filenames, this.shareStatus});
  final List<String> filenames;
  final ShareResultStatus? shareStatus;
}

class SecondaryOrderDocumentFailure implements Exception {
  const SecondaryOrderDocumentFailure(this.code, this.message);
  final String code;
  final String message;
  @override
  String toString() => message;
}

class SecondaryOrderDocumentService {
  SecondaryOrderDocumentService(this._api);
  final Dio _api;

  Future<SecondaryOrderDocumentResult?> run({
    required String orderId,
    required String format,
    required SecondaryOrderDocumentAction action,
  }) async {
    try {
      final infoResponse = await _api.get<Map<String, dynamic>>(
        '/secondary-orders/$orderId/document',
        queryParameters: const {'format': 'info'},
      );
      final info = infoResponse.data ?? const <String, dynamic>{};
      final pageCount = format == 'png'
          ? (info['pageCount'] as num? ?? info['pages'] as num? ?? 1).toInt()
          : 1;
      if (pageCount < 1 || pageCount > 100) {
        throw const SecondaryOrderDocumentFailure(
            'DOCUMENT_INVALID', 'The order copy has an invalid page count.');
      }

      final revision = (info['revision'] as num? ?? 1).toInt();
      final orderNumber = _safe('${info['orderNumber'] ?? 'order'}');
      final serverBase = _safe('${info['filenameBase'] ?? ''}');
      final base = serverBase.isEmpty
          ? 'Avenza-SO-$orderNumber-r$revision'
          : serverBase;
      final generatedAt = DateTime.now();
      final stamp = _timestamp(generatedAt);
      final filenames = <String>[];
      final payloads = <({String name, Uint8List bytes, String mime})>[];

      for (var page = 1; page <= pageCount; page++) {
        final response = await _api.get<List<int>>(
          '/secondary-orders/$orderId/document',
          queryParameters: {'format': format, 'page': page},
          options: Options(responseType: ResponseType.bytes),
        );
        final bytes = Uint8List.fromList(response.data ?? const []);
        _validate(bytes, format);
        final filename = secondaryOrderDocumentFilename(base: base, generatedAt: generatedAt,
            format: format, page: page, pageCount: pageCount);
        filenames.add(filename);
        payloads.add((
          name: filename,
          bytes: bytes,
          mime: format == 'pdf' ? 'application/pdf' : 'image/png'
        ));
      }

      if (action == SecondaryOrderDocumentAction.download) {
        final saved = <String>[];
        for (final payload in payloads) {
          final result = await FilePicker.platform.saveFile(
            dialogTitle: format == 'pdf'
                ? 'Save order PDF'
                : 'Save order image ${saved.length + 1} of ${payloads.length}',
            fileName: payload.name,
            type: FileType.custom,
            allowedExtensions: [format],
            bytes: payload.bytes,
          );
          if (result == null) {
            if (saved.isEmpty) {
              throw const SecondaryOrderDocumentFailure(
                  'DOWNLOAD_CANCELLED', 'Download cancelled.');
            }
            break;
          }
          saved.add(payload.name);
        }
        return SecondaryOrderDocumentResult(filenames: saved);
      }

      final root = await getTemporaryDirectory();
      await _removeExpired(root);
      final folder = Directory(
          '${root.path}${Platform.pathSeparator}secondary_order_share${Platform.pathSeparator}$orderId${Platform.pathSeparator}$stamp');
      await folder.create(recursive: true);
      final files = <XFile>[];
      for (final payload in payloads) {
        final file = File('${folder.path}${Platform.pathSeparator}${payload.name}');
        await file.writeAsBytes(payload.bytes, flush: true);
        files.add(XFile(file.path, mimeType: payload.mime, name: payload.name));
      }
      final result = await SharePlus.instance.share(ShareParams(
        files: files,
        fileNameOverrides: filenames,
        title: 'Share order copy',
        subject: '${info['orderNumber'] ?? 'Secondary order'} booking copy',
      ));
      if (result.status == ShareResultStatus.unavailable) {
        throw const SecondaryOrderDocumentFailure(
            'SHARE_UNAVAILABLE', 'No compatible application is available to share this order copy.');
      }
      return SecondaryOrderDocumentResult(
          filenames: filenames, shareStatus: result.status);
    } on SecondaryOrderDocumentFailure {
      rethrow;
    } on DioException catch (error) {
      final status = error.response?.statusCode;
      if (status == 401 || status == 403) {
        throw const SecondaryOrderDocumentFailure(
            'ACCESS_DENIED', 'You no longer have access to this order copy.');
      }
      if (status == 409) {
        throw const SecondaryOrderDocumentFailure(
            'DOCUMENT_NOT_READY', 'Confirm the order before generating its copy.');
      }
      if (error.type == DioExceptionType.connectionTimeout ||
          error.type == DioExceptionType.receiveTimeout ||
          error.type == DioExceptionType.connectionError) {
        throw const SecondaryOrderDocumentFailure(
            'NETWORK_UNAVAILABLE', 'The order copy could not be downloaded. Check your connection and retry.');
      }
      throw const SecondaryOrderDocumentFailure(
          'DOCUMENT_GENERATION_FAILED', 'The order copy could not be generated. Please retry.');
    } on PlatformException {
      throw const SecondaryOrderDocumentFailure(
          'SHARE_UNAVAILABLE', 'The phone could not open the selected file or sharing application.');
    } on FileSystemException {
      throw const SecondaryOrderDocumentFailure(
          'DOCUMENT_WRITE_FAILED', 'The phone could not prepare the order copy. Check available storage and retry.');
    }
  }

  void recordShareOpened(String orderId, String format) {
    unawaited(_recordShareOpened(orderId, format));
  }

  Future<void> _recordShareOpened(String orderId, String format) async {
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        await _api.post('/secondary-orders/$orderId/share-events',
            data: {'action': 'share_opened', 'format': format});
        return;
      } catch (_) {
        // Audit delivery cannot block a valid native share operation. Retry in
        // the background while the application process remains available.
        if (attempt < 2) {
          await Future<void>.delayed(Duration(seconds: 1 << attempt));
        }
      }
    }
  }

  static void _validate(Uint8List bytes, String format) {
    if (format == 'pdf') {
      if (bytes.length < 6 || bytes[0] != 0x25 || bytes[1] != 0x50 ||
          bytes[2] != 0x44 || bytes[3] != 0x46 || bytes[4] != 0x2D) {
        throw const SecondaryOrderDocumentFailure(
            'DOCUMENT_INVALID', 'The generated PDF is invalid. Please retry.');
      }
      return;
    }
    const png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if (bytes.length < png.length ||
        List.generate(png.length, (i) => bytes[i] == png[i]).contains(false)) {
      throw const SecondaryOrderDocumentFailure(
          'DOCUMENT_INVALID', 'The generated image is invalid. Please retry.');
    }
  }

  static String _safe(String value) => value.trim()
      .replaceAll(RegExp(r'[^A-Za-z0-9_-]+'), '-')
      .replaceAll(RegExp(r'-+'), '-')
      .replaceAll(RegExp(r'^-|-$'), '');

  static String _timestamp(DateTime value) {
    String two(int n) => n.toString().padLeft(2, '0');
    String three(int n) => n.toString().padLeft(3, '0');
    return '${value.year}${two(value.month)}${two(value.day)}-'
        '${two(value.hour)}${two(value.minute)}${two(value.second)}${three(value.millisecond)}';
  }

  static Future<void> _removeExpired(Directory temporaryRoot) async {
    final root = Directory(
        '${temporaryRoot.path}${Platform.pathSeparator}secondary_order_share');
    if (!await root.exists()) return;
    final cutoff = DateTime.now().subtract(const Duration(hours: 24));
    await for (final entity in root.list(recursive: true)) {
      if (entity is! Directory) continue;
      try {
        if ((await entity.stat()).modified.isBefore(cutoff)) {
          await entity.delete(recursive: true);
        }
      } catch (_) {
        // A receiving application may still be reading this directory.
      }
    }
  }
}
