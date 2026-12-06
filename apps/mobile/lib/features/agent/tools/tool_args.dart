/// Reading arguments that a model chose.
///
/// Distinct from `tool_fields.dart`, which reads *cached payloads* — rows the
/// API sent, whose worst fault is an unexpected field name. These are arguments
/// a language model emitted, and their worst fault is being any type at all.
///
/// Today the intent router supplies them and they are well-formed, so a plain
/// `args['days'] as int?` works. The moment a 270M model is selecting tools it
/// stops working: models emit `"thirty"` for a number, `1.5` for a count, a
/// bare `false` for a name. A cast throws a `TypeError` that reaches a rep as
/// the whole feature crashing, and no prompt instruction prevents a small model
/// from sending it — grammar-constrained decoding narrows the shapes but does
/// not make the values sensible.
///
/// So nothing here throws. A value that cannot be understood falls back to
/// something defensible, because a slightly wrong window is recoverable and a
/// crash is not.
library;

/// An integer argument, however the model spelled it.
///
/// [min] exists because a nonsense window is worse than a wrong one: a
/// `days: -1` window puts the cutoff in the future, so every doctor reads as
/// unvisited and the rep is told to re-cover their whole territory.
int toolArgInt(
  Map<String, Object?> args,
  String name, {
  required int fallback,
  int min = 1,
  int max = 3650,
}) {
  final value = args[name];
  int? parsed;
  if (value is int) {
    parsed = value;
  } else if (value is num) {
    // `1.5` days is not a window a rep asked for, but rounding it beats
    // refusing to answer.
    parsed = value.round();
  } else if (value is String) {
    parsed = num.tryParse(value.trim())?.round();
  }
  if (parsed == null) return fallback;
  return parsed < min ? min : (parsed > max ? max : parsed);
}

/// A string argument, or null when there is nothing usable in it.
///
/// Numbers are accepted and stringified — a model answering "which product?"
/// with a code rather than a name is asking a real question. Booleans and
/// everything else are dropped rather than rendered: searching a rep's samples
/// for "false" returns nothing and looks like an empty shelf, whereas dropping
/// the filter shows them their stock.
String? toolArgString(Map<String, Object?> args, String name) {
  final value = args[name];
  if (value is String) {
    final trimmed = value.trim();
    return trimmed.isEmpty ? null : trimmed;
  }
  if (value is num) return value.toString();
  return null;
}
