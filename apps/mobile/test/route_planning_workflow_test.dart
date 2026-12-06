import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pharmarep_mobile/core/api/tour_plan_api.dart';
import 'package:pharmarep_mobile/core/theme/app_theme.dart';
import 'package:pharmarep_mobile/features/tour_plan/route_planner.dart';
import 'package:pharmarep_mobile/features/tour_plan/stop_picker.dart';
class FakeRoutes extends TourPlanApi {
 FakeRoutes():super(Dio());
 @override Future<List<TourPlanOrgRoute>> orgRoutes(String id) async=>[const TourPlanOrgRoute(id:'r',name:'Market Route',total:2,doctors:1,chemists:1,stockists:0,farms:0)];
 @override Future<List<TourPlanRouteClient>> orgRouteClients(String h,String r) async=>[
  const TourPlanRouteClient(id:'d',type:'doctor',name:'Doctor One',routeId:'r',routeName:'Market Route'),
  const TourPlanRouteClient(id:'c',type:'chemist',name:'Chemist One',routeId:'r',routeName:'Market Route'),
 ];
}
void main(){testWidgets('Route check updates saved calls immediately; review exposes planning actions and exceptions',(tester) async {
 tester.view.physicalSize=const Size(1200,1600);tester.view.devicePixelRatio=1;
 addTearDown(tester.view.resetPhysicalSize);addTearDown(tester.view.resetDevicePixelRatio);
 final selection=StopSelection(doctors:{'manual'});int? saved;
 await tester.pumpWidget(ProviderScope(overrides:[tourPlanApiProvider.overrideWithValue(FakeRoutes())],child:MaterialApp(theme:AppTheme.light(),home:Scaffold(body:StatefulBuilder(builder:(context,refresh)=>SingleChildScrollView(child:Column(children:[
  RoutePlanner(territoryId:'hq',selection:selection,onChanged:(_)=>refresh((){}),planningActionsBuilder:(client)=>Column(children:[if(client.type=='doctor') const Text('Plan samples'),const Text('Plan e-detailing')])),
  TextButton(onPressed:()=>saved=selection.total,child:const Text('Add day')),
 ])))))));
 await tester.pumpAndSettle();await tester.tap(find.text('Market Route'));await tester.pumpAndSettle();
 expect(selection.total,3);expect(find.text('2 calls selected from Routes'),findsOneWidget);
 await tester.tap(find.text('Add day'));expect(saved,3);
 await tester.tap(find.text('Review 2 clients'));await tester.pumpAndSettle();
 expect(find.text('Plan samples'),findsOneWidget);expect(find.text('Plan e-detailing'),findsNWidgets(2));
 await tester.tap(find.widgetWithText(CheckboxListTile,'Doctor One'));await tester.pumpAndSettle();
 expect(selection.doctors,{'manual'});expect(selection.chemists,{'c'});expect(find.text('Plan samples'),findsNothing);
 await tester.tap(find.widgetWithText(CheckboxListTile,'Chemist One'));await tester.pumpAndSettle();
 expect(selection.total,1);expect(find.text('Chemist One'),findsOneWidget);
 });}
