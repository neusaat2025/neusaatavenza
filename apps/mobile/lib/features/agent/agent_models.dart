import 'tools/agent_tool.dart';

enum AgentPriority { urgent, high, normal, low }

enum AgentProvenance { localAi, deterministic }

class AgentResponsibility {
  const AgentResponsibility({
    required this.id,
    required this.module,
    required this.title,
    required this.detail,
    required this.priority,
    this.route,
  });

  final String id;
  final String module;
  final String title;
  final String detail;
  final AgentPriority priority;
  final String? route;
}

class AgentSource {
  const AgentSource({required this.module, required this.label, this.updatedAt});
  final String module;
  final String label;
  final DateTime? updatedAt;

  Map<String, dynamic> toJson() => {
        'module': module,
        'label': label,
        'updatedAt': updatedAt?.toIso8601String(),
      };
}

class AgentAnswer {
  const AgentAnswer({
    required this.runId,
    required this.text,
    required this.provenance,
    required this.sources,
    this.rows = const [],
    this.truncated = false,
    this.stoppedEarly = false,
    this.freshness = DataFreshness.cached,
  });

  final String runId;
  final String text;
  final AgentProvenance provenance;
  final List<AgentSource> sources;

  /// Structured rows behind the answer, when a tool produced it.
  ///
  /// These come from the device's own database and are rendered directly — no
  /// model writes them. That is what makes a wrong doctor name impossible
  /// rather than merely discouraged: the model's job is to pick the tool, and
  /// the tool's answer is the data itself.
  ///
  /// Empty for a generated answer, which stays plain prose in [text].
  final List<ToolRow> rows;

  /// More rows matched than are listed.
  ///
  /// Surfaced rather than hidden: a rep acting on "3 doctors" when there were
  /// thirty is worse off than one told the list was shortened.
  final bool truncated;

  /// Generation hit the time ceiling before the model finished its sentence.
  ///
  /// Distinct from [truncated], which is about rows. This is about prose, and
  /// it is shown rather than hidden because the difference matters: an answer
  /// that stops mid-thought is still useful, but a rep must not read the last
  /// clause as the model's conclusion.
  final bool stoppedEarly;

  /// Whether the rows came from the device or the server.
  ///
  /// Shown next to the provenance label. A figure synced this morning and one
  /// fetched thirty seconds ago are different facts, and a rep quoting one
  /// upward should know which they have.
  final DataFreshness freshness;
}

class AgentActionProposal {
  const AgentActionProposal({
    required this.runId,
    required this.module,
    required this.title,
    required this.endpoint,
    required this.method,
    required this.payload,
  });

  final String runId;
  final String module;
  final String title;
  final String endpoint;
  final String method;
  final Map<String, dynamic> payload;
}


/// The sentence to put in front of a rep when a question fails.
///
/// Every refusal in `LocalRoleAgent.ask` is a `StateError` whose message is
/// already written for a rep — "This phone is too hot to run the AI right now",
/// "The AI model is still downloading". `toString()` prefixes all of those with
/// "Bad state: ", so careful copy reached the screen looking like a crash. The
/// phrasing was doing its job; the rendering was undoing it.
///
/// Lives here rather than on a screen because the chat, the explain sheet and
/// the inline cards all need the same answer to the same question.
String agentErrorText(Object error) {
  if (error is StateError) return error.message;
  // Anything else is a genuine fault rather than a considered refusal, and its
  // text was never written to be read. Say something true instead of leaking a
  // type name into the UI.
  return 'Something went wrong answering that. Please try again.';
}
