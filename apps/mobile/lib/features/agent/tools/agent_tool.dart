/// Tools the agent can run against data already on the device.
///
/// ## Why this exists
///
/// The agent could not answer *"which doctors have I not seen this month?"*,
/// because it had never been shown a visit. Its whole context was a static
/// responsibility board and eight unranked coaching cards, and it took a single
/// completion over that. It was a chatbot with a fixed briefing.
///
/// The device already holds the answer — 17 modules of cached entities, an
/// offline queue, visits, doctors, products — all of it queryable offline. What
/// was missing was not a model and not data, but tools over the data.
///
/// ## The design rule: the model selects, the database answers
///
/// A tool returns **structured rows**, and the UI renders them. No model writes
/// the answer text. That is not only a latency argument, though it is a large
/// one — it is the correctness argument:
///
/// * A hallucinated doctor name becomes impossible rather than discouraged. The
///   old prompt enforced "never invent business facts" by *asking politely*,
///   which a sub-2B model under budget pressure will ignore.
/// * The expensive part of a turn disappears. Selecting a tool is a handful of
///   tokens; writing a paragraph is hundreds, and on a mid-range phone that is
///   the difference between one second and one minute.
///
/// Tools are therefore usable with no model at all, which is what makes the
/// deterministic tier possible and what keeps the agent working while a model is
/// still downloading or the device is too hot to infer.
library;


/// One search hit, independent of where it came from.
class ToolSearchHit {
  const ToolSearchHit({
    required this.module,
    required this.label,
    this.detail = '',
    this.id,
  });

  final String module;
  final String label;
  final String detail;
  final String? id;
}

/// How many queued items are in each state.
typedef QueueCounts = ({int waiting, int stuck});

/// Where a tool reads from, and who is asking.
///
/// Reads are **functions, not a database**. That is deliberate on two counts.
///
/// A tool does not need to know that the cache is SQLite, so it should not be
/// coupled to it. And more practically: `sqflite_common_ffi` was removed from
/// this project on purpose — it pulls `sqlite3` >= 3.5, whose build hook
/// downloads a native library per target and breaks the Android build on a
/// machine with no network, and a dev-only test convenience must not be able to
/// break the shipping build (see `entity_cache_search_test.dart`).
///
/// Concrete database objects here would have made these tools testable only by
/// re-adding that dependency. Behind three function types they are testable with
/// plain lists, and [ToolContext.from] is the one place production wires them to
/// the real cache.
/// Where an answer came from.
///
/// Carried on every result and shown to the rep, because a figure synced this
/// morning and a figure fetched thirty seconds ago are different facts. Someone
/// quoting one upward needs to know which they are holding.
enum DataFreshness {
  /// Fetched from the server during this answer.
  live,

  /// Read from the device's cache. Correct as of the last sync, which may have
  /// been hours ago or — for a module never opened — never.
  cached,

  /// Neither source could answer. Distinct from an empty result: 'no doctors'
  /// and 'could not look' must never read the same way.
  unavailable,
}

class ToolContext {
  const ToolContext({
    required this.readModule,
    required this.search,
    required this.queueCounts,
    this.fetch,
    required this.tenantId,
    required this.userId,
    required this.now,
  });

  /// Every cached row for a module — 'doctors', 'visits', 'samples'.
  final Future<List<Map<String, dynamic>>> Function(String module) readModule;

  /// Ranked search across everything cached for this tenant.
  final Future<List<ToolSearchHit>> Function(String query, int limit) search;

  /// Offline queue depth, split by whether it clears itself.
  final Future<QueueCounts> Function() queueCounts;

  /// Fetch rows from the server, or null when it cannot be reached.
  ///
  /// Null and empty mean different things and both are normal: null is 'no
  /// connection, or the call failed', empty is 'the server has nothing'. A tool
  /// that conflates them tells a rep their territory is empty when their signal
  /// dropped.
  ///
  /// **No role filtering happens here or in any tool.** The request carries the
  /// signed-in user's own token and every route already scopes by role server
  /// side — `territoryScopeWhere`, `assertRepVisible`, and the reports scope
  /// module. Duplicating that on the device would create two answers to the
  /// same question, and the one that leaks is the one nobody tested.
  ///
  /// Optional. Absent means offline, and that is deliberately the same code
  /// path as a failed call so there is one behaviour to reason about.
  /// Returns the decoded body, or null when the call could not be made.
  ///
  /// Deliberately the raw body rather than rows: the endpoints do not agree on
  /// a shape (`items`, `reps`, `gaps`, and one object holding several lists),
  /// and putting that knowledge in the transport would make it untestable
  /// without a real HTTP client. The seam fetches; [rows] interprets.
  final Future<Object?> Function(
    String path,
    Map<String, Object?> query,
  )? fetch;

  final String tenantId;
  final String userId;

  /// Injected rather than read from the clock, so "this month" is testable and
  /// a boundary can be pinned rather than depending on the hour the suite runs.
  final DateTime now;

  /// Rows for a module: cache first, then the server.
  ///
  /// The single place the two sources are combined, so every tool degrades the
  /// same way instead of each inventing its own fallback. The order is
  /// deliberate and not merely a performance choice — reps are often offline,
  /// and an agent that reaches for the network first is slow when it works and
  /// broken when it does not.
  ///
  /// [path] is optional: a tool with no server equivalent simply omits it and
  /// gets cache-only behaviour, which is what every tool does today.
  /// [key] names the field holding the list, for endpoints that wrap it. Pass
  /// it whenever the body has more than one list — `/daily-plan` returns both
  /// `plannedStops` and `completedVisits`, and guessing between them would
  /// silently answer a different question than the one asked.
  ///
  /// [accept] keeps only the rows that can answer this question, and decides
  /// whether the cache counts as a hit. Without it, "the cache has rows" is
  /// taken to mean "the cache has the answer", and those are not the same thing:
  /// the bootstrap snapshot fills the `visits` module with *upcoming* visits, so
  /// a tool counting calls made today would find rows, stop, and report next
  /// week's plan as this morning's work.
  Future<FreshRows> rows(
    String module, {
    String? path,
    Map<String, Object?> query = const {},
    String? key,
    bool Function(Map<String, dynamic> row)? accept,
  }) async {
    List<Map<String, dynamic>> cached = const [];
    var cacheFailed = false;
    try {
      cached = await readModule(module);
      if (accept != null) cached = cached.where(accept).toList();
    } catch (_) {
      // Not fatal on its own — the server may still answer. But it must be
      // remembered: an unreadable cache with nowhere else to look is 'could not
      // look', and reporting it as 'nothing there' is how a rep gets told their
      // morning did not happen.
      cacheFailed = true;
    }
    if (cached.isNotEmpty) {
      return (rows: cached, freshness: DataFreshness.cached);
    }

    // Nothing cached. This is the case that produced "I have no doctors cached
    // on this device yet" for an admin whose tenant has thousands of them.
    final fetcher = fetch;
    if (path == null || fetcher == null) {
      return (
        rows: const <Map<String, dynamic>>[],
        freshness: cacheFailed ? DataFreshness.unavailable : DataFreshness.cached,
      );
    }

    final body = await fetcher(path, query);
    if (body == null) {
      return (rows: const <Map<String, dynamic>>[], freshness: DataFreshness.unavailable);
    }
    var fetched = rowsFromBody(body, key: key);
    if (fetched != null && accept != null) {
      fetched = fetched.where(accept).toList();
    }
    if (fetched == null) {
      // Reached the server but could not find the list. Treated as 'could not
      // look' rather than 'nothing there', because the alternative is telling a
      // rep their territory is empty on the strength of a parsing miss.
      return (rows: const <Map<String, dynamic>>[], freshness: DataFreshness.unavailable);
    }
    return (rows: fetched, freshness: DataFreshness.live);
  }
}

/// Rows and where they came from.
typedef FreshRows = ({List<Map<String, dynamic>> rows, DataFreshness freshness});

/// Pull the list of rows out of a decoded response body.
///
/// Null means the shape was not understood, which callers must treat as 'could
/// not look' rather than 'nothing there'.
///
/// [key] wins when given. Without one this accepts a bare list, then the
/// conventional wrappers, and finally a single unambiguous list — that last
/// rule is what lets `{reps: [...]}` and `{gaps: [...]}` work without teaching
/// this function every endpoint's vocabulary. When two fields hold lists and no
/// key was named, it gives up instead of picking one, because picking wrong
/// answers a different question with full confidence.
List<Map<String, dynamic>>? rowsFromBody(Object? body, {String? key}) {
  List<Map<String, dynamic>> asRows(List<dynamic> list) =>
      list.whereType<Map>().map(Map<String, dynamic>.from).toList();

  if (body is List) return asRows(body);
  if (body is! Map) return null;

  if (key != null) {
    // `outer[].inner` flattens one level of nesting. `/samples/stock` returns a
    // shelf per territory, each holding the product lines a rep actually asked
    // about; without this the tool would read the shelves as if they were
    // products and confidently report zero units.
    if (key.contains('[].')) {
      final parts = key.split('[].');
      if (parts.length != 2) return null;
      final outer = body[parts.first];
      if (outer is! List) return null;
      final flat = <Map<String, dynamic>>[];
      for (final group in outer.whereType<Map>()) {
        final inner = group[parts.last];
        if (inner is! List) continue;
        for (final row in inner.whereType<Map>()) {
          // The group's own scalar fields are folded in beneath the row's, so a
          // line keeps the territory it sits on without overwriting anything.
          flat.add({
            for (final e in group.entries)
              if (e.value is! List && e.value is! Map) e.key.toString(): e.value,
            ...Map<String, dynamic>.from(row),
          });
        }
      }
      return flat;
    }
    final named = body[key];
    // A named key that is absent or not a list is a contract change, not an
    // empty result — say so rather than reporting zero rows.
    return named is List ? asRows(named) : null;
  }

  for (final candidate in const ['items', 'data', 'results', 'rows']) {
    final value = body[candidate];
    if (value is List) return asRows(value);
  }

  final lists = body.values.whereType<List>().toList();
  if (lists.length == 1) return asRows(lists.single);

  return null;
}

/// One line of a structured answer.
class ToolRow {
  const ToolRow({required this.title, this.subtitle, this.trailing, this.id});

  final String title;
  final String? subtitle;

  /// Right-aligned value — a count, a date, a distance.
  final String? trailing;

  /// The entity this row came from, so the UI can navigate to it.
  final String? id;

  /// Rows are persisted with the answer so chat history keeps them.
  ///
  /// Without this, scrolling back to yesterday's coverage question shows the
  /// summary sentence and loses the nine doctors it was about — which is the
  /// part a rep actually acts on, and the part no model wrote.
  Map<String, dynamic> toJson() => {
        'title': title,
        if (subtitle != null) 'subtitle': subtitle,
        if (trailing != null) 'trailing': trailing,
        if (id != null) 'id': id,
      };

  /// Read back defensively: a row written by an older build may be missing
  /// fields this one expects, and a history screen must never be the thing
  /// that crashes.
  static ToolRow fromJson(Map<String, dynamic> json) => ToolRow(
        title: json['title']?.toString() ?? '',
        subtitle: json['subtitle']?.toString(),
        trailing: json['trailing']?.toString(),
        id: json['id']?.toString(),
      );
}

/// What a tool produced.
///
/// [summary] is the one line that goes in the chat transcript and is written by
/// the tool, never by a model. [rows] are rendered as a card beneath it.
class ToolResult {
  const ToolResult({
    required this.summary,
    this.rows = const [],
    this.truncated = false,
    this.freshness = DataFreshness.cached,
  });

  /// Nothing found. Distinguished from an error: a rep with full coverage and a
  /// rep whose cache has not synced need different sentences.
  const ToolResult.empty(String summary, {DataFreshness freshness = DataFreshness.cached})
      : this(summary: summary, freshness: freshness);

  final String summary;
  final List<ToolRow> rows;

  /// More matched than were returned. Stated rather than hidden, because a rep
  /// acting on "3 doctors" when there were 30 is worse than a slower answer.
  final bool truncated;

  /// Where these rows came from, shown with the answer.
  ///
  /// Defaults to `cached`, which is the honest default: a tool that has not been
  /// taught to reach the server has only ever read the device.
  final DataFreshness freshness;

  bool get isEmpty => rows.isEmpty;
}

/// A parameter a tool accepts.
///
/// Declared rather than parsed ad hoc so the same definition can drive the
/// deterministic router today and a JSON Schema for constrained tool-calling
/// later — the two must not drift, or the model will be offered a tool the
/// executor cannot run.
class ToolParam {
  const ToolParam({
    required this.name,
    required this.description,
    this.required = false,
    this.type = ToolParamType.string,
  });

  final String name;
  final String description;
  final bool required;
  final ToolParamType type;
}

enum ToolParamType { string, integer, date }

/// Something the agent can do with local data.
abstract class AgentTool {
  /// Stable wire name. It reaches a model's tool schema and a saved intent, so
  /// renaming one breaks both.
  String get name;

  /// What it answers, in the words a rep would use. This is the text a model
  /// selects on, so it is product copy rather than a code comment.
  String get description;

  List<ToolParam> get params;

  /// Read-only tools return rows. A tool that would change anything must
  /// instead produce a proposal for [confirmMutation] — nothing here writes.
  Future<ToolResult> run(ToolContext ctx, Map<String, Object?> args);
}

/// The tools this build knows about.
class ToolRegistry {
  ToolRegistry(List<AgentTool> tools)
      : _byName = {for (final t in tools) t.name: t} {
    if (_byName.length != tools.length) {
      // Two tools sharing a name means one silently shadows the other, and
      // which one wins depends on list order.
      throw ArgumentError('Duplicate tool name in registry');
    }
  }

  final Map<String, AgentTool> _byName;

  List<AgentTool> get all => _byName.values.toList(growable: false);

  AgentTool? byName(String name) => _byName[name];

  /// Run a tool by name, or explain why it could not run.
  ///
  /// An unknown name is a normal outcome once a model is selecting the tool —
  /// they invent names under pressure — so it returns a result rather than
  /// throwing.
  Future<ToolResult> run(
    ToolContext ctx,
    String name,
    Map<String, Object?> args,
  ) async {
    final tool = _byName[name];
    if (tool == null) {
      return const ToolResult.empty("I don't have a way to answer that yet.");
    }
    for (final param in tool.params.where((p) => p.required)) {
      if (args[param.name] == null) {
        return ToolResult.empty('I need the ${param.name} to answer that.');
      }
    }
    return tool.run(ctx, args);
  }
}
