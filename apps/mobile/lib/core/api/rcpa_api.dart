import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dio_client.dart';

/// Whose product the prescription is for.
///
/// The API has always accepted both. Mobile only ever sent third-party
/// entries, so a rep could record what competitors were prescribing but never
/// what *we* were — half the point of an audit.
enum RcpaSource { own, thirdParty }

extension RcpaSourceX on RcpaSource {
  String get wire => this == RcpaSource.own ? 'own' : 'third_party';
  String get label => this == RcpaSource.own ? 'Our product' : 'Competitor';

  static RcpaSource fromWire(String? v) =>
      v == 'own' ? RcpaSource.own : RcpaSource.thirdParty;
}

class RcpaEntry {
  const RcpaEntry({
    required this.id,
    required this.doctorId,
    required this.doctorName,
    required this.brand,
    required this.company,
    required this.qtyPerMonth,
    required this.date,
    this.source = RcpaSource.thirdParty,
    this.chemistId,
    this.chemistName,
    this.productId,
    this.productName,
    this.notes,
    this.visitId,
    this.territoryId,
    this.territoryName,
  });

  final String id;
  final String doctorId;
  final String doctorName;

  /// For an own-product entry the API derives these from the product master.
  final String brand;
  final String company;

  final int qtyPerMonth;
  final DateTime date;
  final RcpaSource source;

  /// The audited pharmacy. RCPA is a *retail chemist* prescription audit, so
  /// this is where the count came from — it was absent from the model
  /// entirely, though the API stores and returns it.
  final String? chemistId;
  final String? chemistName;

  final String? productId;
  final String? productName;
  final String? notes;
  final String? visitId;
  final String? territoryId;
  final String? territoryName;

  bool get isOwn => source == RcpaSource.own;

  factory RcpaEntry.fromJson(Map<String, dynamic> j) => RcpaEntry(
        id: (j['id'] ?? '').toString(),
        doctorId: (j['doctorId'] ?? '').toString(),
        doctorName: (j['doctorName'] ?? (j['doctor'] is Map ? j['doctor']['name'] : null) ?? 'Doctor')
            .toString(),
        brand: (j['brand'] as String?) ?? '',
        company: (j['company'] as String?) ?? '',
        qtyPerMonth: (j['qtyPerMonth'] as num?)?.toInt() ?? 0,
        date: DateTime.tryParse((j['createdAt'] ?? j['date'] ?? '').toString())?.toLocal() ??
            DateTime.now(),
        source: RcpaSourceX.fromWire(j['source'] as String?),
        chemistId: j['chemistId'] as String?,
        chemistName: j['chemistName'] as String?,
        productId: j['productId'] as String?,
        productName: j['productName'] as String?,
        notes: j['notes'] as String?,
        visitId: j['visitId'] as String?,
        territoryId: j['territoryId'] as String?,
        territoryName: j['territoryName'] as String?,
      );
}

/// Tenant-wide rollup returned alongside every list page.
///
/// Mobile used to add up whatever rows happened to be loaded, so the headline
/// numbers only ever reflected the first page and "doctors with competitors"
/// did not exist at all.
class RcpaSummary {
  const RcpaSummary({
    required this.totalRxPerMonth,
    required this.doctorsWithCompetitors,
    required this.topCompetitors,
  });

  final int totalRxPerMonth;
  final int doctorsWithCompetitors;
  final List<RcpaCompetitor> topCompetitors;

  static const empty = RcpaSummary(
    totalRxPerMonth: 0,
    doctorsWithCompetitors: 0,
    topCompetitors: [],
  );

  factory RcpaSummary.fromJson(Map<String, dynamic> j) => RcpaSummary(
        totalRxPerMonth: (j['totalRxPerMonth'] as num?)?.toInt() ?? 0,
        doctorsWithCompetitors: (j['doctorsWithCompetitors'] as num?)?.toInt() ?? 0,
        topCompetitors: ((j['topCompetitors'] as List?) ?? const [])
            .whereType<Map>()
            .map((m) => RcpaCompetitor.fromJson(Map<String, dynamic>.from(m)))
            .toList(),
      );
}

class RcpaCompetitor {
  const RcpaCompetitor({required this.company, required this.rxPerMonth});
  final String company;
  final int rxPerMonth;

  factory RcpaCompetitor.fromJson(Map<String, dynamic> j) => RcpaCompetitor(
        company: (j['company'] as String?) ?? '—',
        rxPerMonth: (j['rxPerMonth'] as num?)?.toInt() ?? 0,
      );
}

class RcpaPage {
  const RcpaPage({
    required this.items,
    required this.page,
    required this.total,
    required this.totalPages,
    required this.summary,
  });

  final List<RcpaEntry> items;
  final int page;
  final int total;
  final int totalPages;
  final RcpaSummary summary;

  bool get hasMore => page < totalPages;

  static const empty = RcpaPage(
    items: [],
    page: 1,
    total: 0,
    totalPages: 1,
    summary: RcpaSummary.empty,
  );
}

class RcpaApi {
  RcpaApi(this._dio);
  final Dio _dio;

  Future<RcpaPage> list({
    String? doctorId,
    String? brand,
    String? company,
    int? minRx,
    int? maxRx,
    String? q,
    String? territoryId,
    int page = 1,
    int limit = 25,
  }) async {
    final r = await _dio.get<dynamic>('/rcpa', queryParameters: {
      'page': page,
      'limit': limit,
      if (doctorId != null) 'doctorId': doctorId,
      if (brand != null && brand.isNotEmpty) 'brand': brand,
      if (company != null && company.isNotEmpty) 'company': company,
      if (minRx != null) 'minRx': minRx,
      if (maxRx != null) 'maxRx': maxRx,
      if (q != null && q.isNotEmpty) 'q': q,
      if (territoryId != null) 'territoryId': territoryId,
    });
    final data = r.data;
    if (data is! Map) return RcpaPage.empty;
    final raw = data['items'] ?? data['data'];
    return RcpaPage(
      items: raw is List
          ? raw.whereType<Map<String, dynamic>>().map(RcpaEntry.fromJson).toList()
          : const [],
      page: (data['page'] as num?)?.toInt() ?? page,
      total: (data['total'] as num?)?.toInt() ?? 0,
      totalPages: (data['totalPages'] as num?)?.toInt() ?? 1,
      summary: RcpaSummary.fromJson(
          (data['summary'] as Map?)?.cast<String, dynamic>() ?? const {}),
    );
  }

  /// Records one audited line.
  ///
  /// For [RcpaSource.own] the API derives brand and company from the product
  /// master, so only `productId` is sent; for a competitor, brand and company
  /// are both required.
  Future<void> create({
    required String doctorId,
    required RcpaSource source,
    required int qtyPerMonth,
    String? productId,
    String? brand,
    String? company,
    String? chemistId,
    String? notes,
    String? visitId,
  }) async {
    await _dio.post<dynamic>('/rcpa', data: {
      'doctorId': doctorId,
      'source': source.wire,
      'qtyPerMonth': qtyPerMonth,
      if (source == RcpaSource.own) 'productId': productId,
      if (source == RcpaSource.thirdParty) 'brand': brand,
      if (source == RcpaSource.thirdParty) 'company': company,
      if (chemistId != null) 'chemistId': chemistId,
      if (notes != null && notes.isNotEmpty) 'notes': notes,
      if (visitId != null) 'visitId': visitId,
    });
  }

  /// The API accepts only these four fields on edit.
  Future<void> update(
    String id, {
    String? brand,
    String? company,
    int? qtyPerMonth,
    String? notes,
  }) async {
    await _dio.patch<dynamic>('/rcpa/$id', data: {
      if (brand != null) 'brand': brand,
      if (company != null) 'company': company,
      if (qtyPerMonth != null) 'qtyPerMonth': qtyPerMonth,
      if (notes != null) 'notes': notes.isEmpty ? null : notes,
    });
  }

  Future<void> delete(String id) => _dio.delete<dynamic>('/rcpa/$id');
}

final rcpaApiProvider = Provider<RcpaApi>((ref) => RcpaApi(ref.watch(apiClientProvider)));

/// Everything the list screen narrows on.
typedef RcpaQuery = ({
  String? doctorId,
  String? brand,
  String? company,
  int? minRx,
  int? maxRx,
  String? q,
  String? territoryId,
  int page,
});

const kRcpaQuery = (
  doctorId: null,
  brand: null,
  company: null,
  minRx: null,
  maxRx: null,
  q: null,
  territoryId: null,
  page: 1,
) as RcpaQuery;

final rcpaPageProvider = FutureProvider.family<RcpaPage, RcpaQuery>(
  (ref, x) => ref.watch(rcpaApiProvider).list(
        doctorId: x.doctorId,
        brand: x.brand,
        company: x.company,
        minRx: x.minRx,
        maxRx: x.maxRx,
        q: x.q,
        territoryId: x.territoryId,
        page: x.page,
      ),
);

/// Unfiltered first page, for screens that just want recent entries.
final rcpaListProvider = FutureProvider<List<RcpaEntry>>(
  (ref) async => (await ref.watch(rcpaPageProvider(kRcpaQuery).future)).items,
);

final rcpaByDoctorProvider = FutureProvider.family<List<RcpaEntry>, String>(
  (ref, doctorId) async =>
      (await ref.watch(rcpaApiProvider).list(doctorId: doctorId)).items,
);
