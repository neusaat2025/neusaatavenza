import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import 'secondary_order_document_service.dart';

Future<void> shareSecondaryOrder(BuildContext context, Dio api, String id,
    {String? phone, bool canShare = true}) async {
  final options = <String, String>{
    'download_pdf': 'Download PDF',
    'download_png': 'Download images',
    if (canShare) 'share_pdf': 'Share PDF',
    if (canShare) 'share_png': 'Share images',
    'history': 'Confirmation & sharing history',
    if (canShare && phone?.isNotEmpty == true)
      'whatsapp': 'Open Stockist WhatsApp',
    if (canShare) 'marked_shared': 'I have shared this order',
  };
  final choice = await showModalBottomSheet<String>(
      context: context,
      useRootNavigator: true,
      builder: (context) => SafeArea(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
            const ListTile(
                title: Text('Order copy'),
                subtitle: Text(
                    'Download a copy or choose the Stockist in the share sheet. Opening a share app does not confirm delivery.')),
            for (final option in options.entries)
              ListTile(
                  title: Text(option.value),
                  onTap: () => Navigator.pop(context, option.key)),
          ])));
  if (choice == null || !context.mounted) return;
  try {
    if (choice == 'history') {
      final response =
          await api.get<Map<String, dynamic>>('/secondary-orders/$id/history');
      if (!context.mounted) return;
      await showModalBottomSheet<void>(
          context: context,
          useRootNavigator: true,
          isScrollControlled: true,
          builder: (context) => SafeArea(
              child: SizedBox(
                  height: MediaQuery.sizeOf(context).height * .7,
                  child: ListView(children: [
                    const ListTile(title: Text('Confirmation & sharing history')),
                    for (final row in response.data?['items'] as List? ?? [])
                      ListTile(
                          title: Text('${row['action']}'.replaceAll('_', ' ')),
                          subtitle: Text(
                              '${row['actorName']} · ${row['createdAt']}${row['revision'] == null ? '' : ' · revision ${row['revision']}'}'))
                  ]))));
      return;
    }
    if (choice == 'marked_shared') {
      await api.post('/secondary-orders/$id/share-events',
          data: {'action': 'marked_shared'});
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Order marked as shared.')));
      }
      return;
    }
    if (choice == 'whatsapp') {
      var number = phone!.replaceAll(RegExp(r'\D'), '');
      if (number.length == 10) number = '91$number';
      if (!RegExp(r'^[1-9][0-9]{9,14}$').hasMatch(number)) {
        throw const SecondaryOrderDocumentFailure(
            'INVALID_PHONE', 'The Stockist needs a valid phone number.');
      }
      final launched = await launchUrl(
          Uri.https('wa.me', '/$number',
              {'text': 'Please find the attached order booking copy.'}),
          mode: LaunchMode.externalApplication);
      if (!launched) {
        throw const SecondaryOrderDocumentFailure(
            'SHARE_UNAVAILABLE', 'WhatsApp could not be opened on this phone.');
      }
      SecondaryOrderDocumentService(api).recordShareOpened(id, 'whatsapp');
      return;
    }

    final isDownload = choice.startsWith('download_');
    final format = choice.endsWith('png') ? 'png' : 'pdf';
    final service = SecondaryOrderDocumentService(api);
    final result = await service.run(
        orderId: id,
        format: format,
        action: isDownload
            ? SecondaryOrderDocumentAction.download
            : SecondaryOrderDocumentAction.share);
    if (result == null || !context.mounted) return;
    if (!isDownload) service.recordShareOpened(id, format);
    final count = result.filenames.length;
    final message = isDownload
        ? count == 1
            ? 'Saved ${result.filenames.first}'
            : 'Saved $count order images.'
        : result.shareStatus == ShareResultStatus.dismissed
            ? 'Share sheet closed.'
            : 'Order copy shared.';
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  } on SecondaryOrderDocumentFailure catch (error) {
    if (error.code == 'DOWNLOAD_CANCELLED') return;
    if (context.mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(error.message)));
    }
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('The order copy could not be prepared. Please retry.')));
    }
  }
}
