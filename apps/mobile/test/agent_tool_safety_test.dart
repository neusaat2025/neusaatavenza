// What a tool is allowed to do, and what it does when called badly.
//
// Two guarantees, and the first is the reason the agent is allowed to exist at
// all: **no tool can write.** That is not enforced by a rule anyone has to
// remember — `ToolContext` hands a tool three read seams and nothing else, so
// there is no writer in scope to call. A write tool must instead produce a
// proposal that a human confirms, through `LocalRoleAgent.confirmMutation`.
//
// The second is that arguments are hostile. Today the router supplies them and
// they are well-formed; the moment a 270M model selects tools, arguments become
// whatever the model emitted — missing, mistyped, or invented. A tool that
// throws on `{'days': 'thirty'}` surfaces to a rep as the whole feature
// crashing, and no amount of prompt instruction prevents a small model from
// sending it.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/features/agent/tools/agent_tool.dart';
import 'package:pharmarep_mobile/features/agent/tools/local_tools.dart';
import 'package:pharmarep_mobile/features/agent/tools/tool_args.dart';

final registry = ToolRegistry(buildLocalTools());

/// A context that records which seams a tool reached for.
class _RecordingContext {
  final calls = <String>[];

  ToolContext build() => ToolContext(
        tenantId: 't1',
        userId: 'u1',
        now: DateTime(2026, 8, 20, 14, 30),
        readModule: (module) async {
          calls.add('readModule:$module');
          return [
            {'id': 'x1', 'name': 'Dr Anand Rao', 'quantity': 3, 'amount': 100},
          ];
        },
        search: (query, limit) async {
          calls.add('search');
          return const [ToolSearchHit(module: 'doctors', label: 'Dr Anand Rao', id: 'x1')];
        },
        queueCounts: () async {
          calls.add('queueCounts');
          return (waiting: 0, stuck: 0);
        },
      );
}

/// The shapes a model actually emits when it gets an argument wrong.
const _hostileArgs = <Map<String, Object?>>[
  {},
  {'days': 'thirty'},
  {'days': -1},
  {'days': 0},
  {'days': 99999},
  {'days': 1.5},
  {'days': null},
  {'query': 42},
  {'query': ''},
  {'product': 12},
  {'unexpected': 'field'},
  {'days': 'thirty', 'query': 42, 'product': false},
];

void main() {
  group('no tool can write', () {
    test('the context offers reads and nothing else', () {
      // Source-level because Dart has no mirrors in Flutter, and precise about
      // the regression it catches: someone adding a write seam to `ToolContext`
      // because a tool needed one. That is the moment the guarantee is lost, and
      // it should cost a failing test rather than a code review nobody runs.
      final contract = File('lib/features/agent/tools/agent_tool.dart').readAsStringSync();

      for (final forbidden in ['insert', 'update(', 'delete', 'enqueue', 'write(', 'AppDatabase']) {
        expect(contract, isNot(contains(forbidden)), reason: 'ToolContext gained "$forbidden"');
      }
    });

    test('running every tool touches only read seams', () async {
      // The runtime half of the same claim. If a tool ever acquires a way to
      // mutate, it will show up here as a call that is not a read.
      const reads = {'readModule', 'search', 'queueCounts'};
      var observed = 0;

      for (final tool in registry.all) {
        final recorder = _RecordingContext();
        await registry.run(recorder.build(), tool.name, const {'query': 'rao', 'days': 30});
        observed += recorder.calls.length;

        for (final call in recorder.calls) {
          expect(reads, contains(call.split(':').first), reason: '${tool.name} called $call');
        }
      }

      // Without this the assertion passes on an empty call list, which is what
      // an un-awaited `run` produces: the tool has not reached a seam yet when
      // the loop inspects the recording.
      expect(observed, greaterThanOrEqualTo(registry.all.length));
    });

    test('no registered tool is named like a mutation', () {
      // A guard for the day someone adds a write tool without the proposal
      // path. It is cheap and it fails loudly at exactly the right moment.
      for (final tool in registry.all) {
        for (final verb in ['create', 'update', 'delete', 'submit', 'send', 'approve', 'save']) {
          expect(tool.name, isNot(contains(verb)), reason: '${tool.name} sounds like a write');
        }
      }
    });
  });

  group('arguments are hostile', () {
    for (final tool in ToolRegistry(buildLocalTools()).all) {
      for (final args in _hostileArgs) {
        test('${tool.name} survives $args', () async {
          final recorder = _RecordingContext();
          final result = await registry.run(recorder.build(), tool.name, args);

          // Never a throw, and always a sentence. "I need the query to answer
          // that" is a fine outcome; a TypeError reaching the UI is not.
          expect(result.summary, isNotEmpty, reason: '${tool.name} with $args');
        });
      }
    }
  });

  group('an unknown tool', () {
    test('is answered rather than thrown, whatever it was called', () async {
      final recorder = _RecordingContext();

      for (final name in ['', 'DROP TABLE visits', 'coverage_gaps ', 'CoverageGaps']) {
        final result = await registry.run(recorder.build(), name, const {});
        expect(result.summary, contains("don't have a way"), reason: name);
      }
    });
  });

  group('reading an argument a model chose', () {
    // Surviving a bad argument is not the same as understanding it. The fuzz
    // group above proves nothing throws; this proves the fallback is the one a
    // rep would want.
    test('a number quoted as text is still a number', () {
      // Models quote numerics constantly, and falling back to 30 here would
      // silently answer a different question than the one asked.
      expect(toolArgInt({'days': '7'}, 'days', fallback: 30), 7);
    });

    test('a word where a number belongs falls back', () {
      expect(toolArgInt({'days': 'thirty'}, 'days', fallback: 30), 30);
    });

    test('a fractional count is rounded rather than refused', () {
      expect(toolArgInt({'days': 1.5}, 'days', fallback: 30), 2);
    });

    test('a negative window is clamped, not honoured', () {
      // The dangerous one. A `days: -1` window puts the cutoff in the future,
      // so every doctor reads as unvisited and the rep is told to re-cover
      // their whole territory — a wrong answer delivered with total confidence.
      expect(toolArgInt({'days': -1}, 'days', fallback: 30), 1);
      expect(toolArgInt({'days': 0}, 'days', fallback: 30), 1);
    });

    test('an absurd window is capped', () {
      expect(toolArgInt({'days': 99999}, 'days', fallback: 30), lessThanOrEqualTo(3650));
    });

    test('a missing argument takes the fallback the tool chose', () {
      expect(toolArgInt(const {}, 'days', fallback: 7), 7);
      expect(toolArgInt(const {'days': null}, 'days', fallback: 7), 7);
    });

    test('a product code is a usable name', () {
      expect(toolArgString({'product': 12}, 'product'), '12');
    });

    test('a boolean is dropped rather than searched for', () {
      // Searching a rep's samples for "false" returns nothing and looks like an
      // empty shelf. Dropping the filter shows them their stock instead.
      expect(toolArgString({'product': false}, 'product'), isNull);
    });

    test('whitespace is nothing', () {
      expect(toolArgString({'query': '   '}, 'query'), isNull);
      expect(toolArgString({'query': '  rao '}, 'query'), 'rao');
    });
  });
}
