import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The e-Detailing picker read "GlucoBalance ? Apex Metabolics ? IMAGE"
/// (2026-12-09): a separator meant to be "·" was saved as "?".
void main() {
  test('no text is joined with a question mark', () {
    final offenders = <String>[];
    for (final file in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      final lines = file.readAsLinesSync();
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].contains("join(' ? ')") || lines[i].contains('join(" ? ")')) offenders.add('${file.path}:${i + 1}');
      }
    }
    expect(offenders, isEmpty, reason: offenders.join('\n'));
  });
}
