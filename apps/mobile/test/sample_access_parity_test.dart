import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/samples/samples_screen.dart';

void main() {
  final source = File('lib/features/samples/samples_screen.dart')
      .readAsStringSync()
      .replaceAll('\r\n', '\n');

  test('the Samples screen still compiles as a mobile route', () {
    expect(const SamplesScreen(), isA<SamplesScreen>());
  });

  test('job title does not grant the operational Samples workspace', () {
    expect(source, contains("can('sample_operations')"));
    expect(source, contains('body: _PlanUsageTab()'));
    expect(source, isNot(contains("role == 'manager'")));
    expect(source, isNot(contains('authNotifierProvider')));
  });

  test('stock mutations require explicit operation levels', () {
    expect(
      source,
      contains("can('sample_operations', AccessLevel.write)"),
    );
    expect(
      source,
      contains("can('sample_operations', AccessLevel.full)"),
    );
  });

  test('the personal workspace shows territory stock instead of generated doctor budgets', () {
    expect(source, contains("Text('Assigned Headquarters'"));
    expect(source, contains("Text('Headquarter sample availability'"));
    expect(source, contains('ref.watch(sampleStockProvider(null))'));
    expect(source, contains("label: 'Available'"));
    expect(source, contains("label: 'Pending'"));
    expect(source, isNot(contains("Text('My doctor allocations'")));
  });
}
