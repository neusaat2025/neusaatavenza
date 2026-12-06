import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/orders/secondary_order_document_service.dart';

void main() {
  test('puts timestamp, page and duplicate disambiguation before the extension', () {
    final first = secondaryOrderDocumentFilename(base: 'Avenza-SO-MG26100003-r2',
      generatedAt: DateTime(2026, 10, 11, 22, 50, 12, 123), format: 'pdf');
    final second = secondaryOrderDocumentFilename(base: 'Avenza-SO-MG26100003-r2',
      generatedAt: DateTime(2026, 10, 11, 22, 50, 12, 124), format: 'pdf');
    final image = secondaryOrderDocumentFilename(base: 'Avenza-SO-MG26100003-r2',
      generatedAt: DateTime(2026, 10, 11, 22, 50, 12, 123), format: 'png', page: 2, pageCount: 3);
    expect(first, 'Avenza-SO-MG26100003-r2-20261011-225012123.pdf');
    expect(second, isNot(first));
    expect(second.endsWith('.pdf'), isTrue);
    expect(image, 'Avenza-SO-MG26100003-r2-20261011-225012123-p2-of-3.png');
    expect(RegExp(r'\.pdf\(\d+\)$').hasMatch(second), isFalse);
  });

  test('known document signatures remain representable as binary bytes', () {
    expect(Uint8List.fromList('%PDF-'.codeUnits).take(5), orderedEquals('%PDF-'.codeUnits));
    expect(Uint8List.fromList(const [0x89, 0x50, 0x4e, 0x47]).length, 4);
  });
}
