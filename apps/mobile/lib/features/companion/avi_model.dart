import 'package:flutter/foundation.dart';

/// Presentation contract, shared by the preview and authenticated live adapter.
/// These states describe recorded work, never a judgement about the user.
enum AviMood {
  ready,
  active,
  attention,
  waiting,
  celebration,
  complete,
  review,
  offline
}

enum AviAppearance { classic, swept, curls }

@immutable
class AviPresentation {
  const AviPresentation({
    required this.mood,
    required this.greeting,
    required this.message,
    required this.actionLabel,
    required this.progressLabel,
    required this.brief,
    this.progress,
    this.eventId,
  });

  final AviMood mood;
  final String greeting;
  final String message;
  final String actionLabel;
  final String progressLabel;
  final String brief;

  /// Null means unknown; it must not look like zero work or a completed plan.
  final double? progress;

  /// A confirmed event reference. A rebuild must not replay a celebration.
  final String? eventId;
}

/// Only used in the explicitly labelled design preview. No production provider
/// imports these examples, and no fixture invokes an operational write.
const aviPreviewScenes = <AviPresentation>[
  AviPresentation(
    mood: AviMood.ready,
    greeting: 'Good morning, Sudi',
    message: 'A fresh start. Your round is ready when you are.',
    actionLabel: 'Check in',
    progressLabel: '0 of 7 planned visits',
    progress: 0,
    brief:
        'Good morning, Sudi. You have seven visits planned today. Check in when you are ready to begin your round. I will help you keep track along the way.',
  ),
  AviPresentation(
    mood: AviMood.active,
    greeting: 'Keep it going, Sudi',
    message: '5 visits completed. Two more on your round.',
    actionLabel: 'Today’s plan',
    progressLabel: '5 of 7 planned visits',
    progress: 5 / 7,
    brief:
        'You have completed five of your seven planned visits, Sudi. There are two more on your round. Open today’s plan when you are ready for the next stop.',
  ),
  AviPresentation(
    mood: AviMood.attention,
    greeting: 'Good afternoon, Sudi',
    message: '5 visits completed. Two reports are ready to finish.',
    actionLabel: 'Finish reports',
    progressLabel: '5 of 7 planned visits',
    progress: 5 / 7,
    brief:
        'Good afternoon, Sudi. You have completed five visits. Two draft reports are ready for you to finish. Capture the details while they are fresh, then return to your plan.',
  ),
  AviPresentation(
    mood: AviMood.waiting,
    greeting: 'You’re up to date, Sudi',
    message: 'Your stock request is with your manager for approval.',
    actionLabel: 'Track request',
    progressLabel: 'Request awaiting approval',
    brief:
        'Your stock request is awaiting your manager’s approval. There is no action for you on that request right now. You can open its history to check the latest recorded status.',
  ),
  AviPresentation(
    mood: AviMood.celebration,
    greeting: 'One more done, Sudi',
    message: 'Your latest visit is synced. Nice progress today.',
    actionLabel: 'View my day',
    progressLabel: '6 of 7 planned visits',
    progress: 6 / 7,
    eventId: 'preview-visit-6',
    brief:
        'Your latest visit has synced successfully, Sudi. Six of your seven planned visits are now complete. You can check the remaining stop and your reports in your day overview.',
  ),
  AviPresentation(
    mood: AviMood.complete,
    greeting: 'A day well wrapped',
    message: 'Today’s planned visits and reports are complete.',
    actionLabel: 'View my day',
    progressLabel: '7 of 7 planned visits',
    progress: 1,
    eventId: 'preview-day-complete',
    brief:
        'Today’s seven planned visits and your reports are complete, Sudi. Your recorded work is synced. You can review the day whenever you need it. Thank you for the care you put into your round.',
  ),
  AviPresentation(
    mood: AviMood.review,
    greeting: 'Good morning, Priya',
    message: 'Three requests are waiting for your review.',
    actionLabel: 'Review requests',
    progressLabel: 'Assigned to you · 3 requests',
    brief:
        'Good morning, Priya. Three requests are waiting for your review. Start with the oldest request and check the details before deciding. Your team will see the recorded outcome after your decision.',
  ),
  AviPresentation(
    mood: AviMood.offline,
    greeting: 'Still here, Sudi',
    message: 'Showing your last synced progress. Updates will follow.',
    actionLabel: 'Sync status',
    progressLabel: 'Last synced at 2:10 PM',
    brief:
        'You are viewing your last synced progress. New work saved on this device may not appear in these totals yet. Open sync status to check what is waiting or needs attention.',
  ),
];
