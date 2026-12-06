import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/detailing_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/tour_plan/plan_detailing_sheet.dart';
DetailingAsset asset(String id,String title,String product)=>DetailingAsset(id:id,title:title,type:'pdf',version:1,sessionCount:0,productId:product,productName:product);
class FakeMaterials extends DetailingApi {
 FakeMaterials():super(Dio());
 final calls=<String>[];
 @override Future<DetailingAssetPage> assets({String? productId,String? principalId,DetailingAssetType? type,String? q,bool unusedOnly=false,String sort='recent',int page=1,int limit=20}) async {
  calls.add('$productId:$page');
  if(productId=='sample')return DetailingAssetPage(items:[asset('s$page','Sample material $page','sample')],page:page,total:2,totalPages:2);
  return DetailingAssetPage(items:[asset('other','Other product material','other')],total:1);
 }
}
void main(){
 testWidgets('sample suggestions include later pages, appear first, and never auto-select',(tester) async {
  final api=FakeMaterials();
  await tester.pumpWidget(ProviderScope(overrides:[detailingApiProvider.overrideWithValue(api)],child:MaterialApp(theme:AppTheme.light(),home:const Scaffold(body:PlanDetailingSheet(targetType:'doctor',targetId:'d',initial:[],suggestedProductIds:{'sample'})))));
  await tester.pumpAndSettle();
  expect(api.calls,contains('sample:2'));expect(find.text('Sample material 2'),findsOneWidget);
  expect(tester.getTopLeft(find.text('Sample material 1')).dy,lessThan(tester.getTopLeft(find.text('Other product material')).dy));
  expect(tester.widgetList<CheckboxListTile>(find.byType(CheckboxListTile)).every((tile)=>tile.value==false),isTrue);
  await tester.tap(find.text('Sample material 1'));await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField),'Other');await tester.pump(const Duration(milliseconds:350));await tester.pumpAndSettle();
  expect(find.text('1 materials selected across all pages'),findsOneWidget);expect(find.text('Other product material'),findsOneWidget);
 });
}
