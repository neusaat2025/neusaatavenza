import 'dart:async';

import 'package:flutter/foundation.dart';

/// The one place an Avenza AI failure is turned into words for the screen.
///
/// Raw exceptions used to be interpolated straight into the UI — "The AI model
/// could not be started on this device: Bad state: The selected GGUF model is
/// missing or incomplete." That told a rep nothing they could act on, and told
/// anyone watching exactly which engine the app runs. The raw error still goes
/// to the debug log; the screen only ever gets one of these sentences.
String friendlyAiError(Object error) {
  debugPrint('[avenza-ai] $error');
  if (error is TimeoutException) {
    return 'This phone took too long to answer. A shorter question usually works.';
  }
  if (error is UnsupportedError) return 'Avenza AI works on Android phones.';
  final text = error.toString().toLowerCase();
  if (text.contains('no space') || text.contains('enospc') || text.contains('storage')) {
    return 'Not enough free space on your phone.';
  }
  if (text.contains('missing') ||
      text.contains('incomplete') ||
      text.contains('download') ||
      text.contains('not ready')) {
    return 'Avenza AI needs to be downloaded again.';
  }
  if (text.contains('socket') || text.contains('network') || text.contains('connection')) {
    return 'Check your internet connection and try again.';
  }
  return "Avenza AI couldn't do that just now. Please try again.";
}
