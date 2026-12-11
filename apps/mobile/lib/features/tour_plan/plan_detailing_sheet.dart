import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:collection/collection.dart';
import '../../core/api/detailing_api.dart';
import '../../core/api/tour_plan_api.dart';
import '../../core/theme/tokens.dart';
import '../../shared/sheet_insets.dart';

/// Product-scoped queries ensure a match beyond the library's first page is suggested.
final plannedProductMaterialsProvider = FutureProvider.autoDispose.family<List<DetailingAsset>, String>((ref, key) async {
  final products = (jsonDecode(key) as List).cast<String>();
  final api = ref.watch(detailingApiProvider);
  final groups = await Future.wait(products.map((id) async {
    final first = await api.assets(productId:id,sort:'title',limit:100);
    final items = [...first.items];
    for(var page=2;page<=first.totalPages;page++) {
      items.addAll((await api.assets(productId:id,sort:'title',limit:100,page:page)).items);
    }
    return items;
  }));
  return {for(final asset in groups.expand((items)=>items)) asset.id:asset}.values.toList();
});

class PlanDetailingSheet extends ConsumerStatefulWidget {
  const PlanDetailingSheet({required this.targetType,required this.targetId,required this.initial,this.suggestedProductIds=const {},super.key});
  final String targetType,targetId;
  final List<PlannedDetailingLine> initial;
  final Set<String> suggestedProductIds;
  @override
  ConsumerState<PlanDetailingSheet> createState()=>_PlanDetailingSheetState();
}
class _PlanDetailingSheetState extends ConsumerState<PlanDetailingSheet> {
  late final Set<String> _selected=widget.initial.map((item)=>item.assetId).toSet();
  final Map<String,DetailingAsset> _known={};
  String _query='';
  int _page=1;
  Timer? _searchDelay;
  @override
  void dispose(){_searchDelay?.cancel();super.dispose();}
  @override
  Widget build(BuildContext context){
    final scheme=Theme.of(context).colorScheme;
    final assets=ref.watch(detailingAssetsProvider((q:_query,productId:'',principalId:'',type:null,unusedOnly:false,sort:'title',page:_page)));
    final ids=widget.suggestedProductIds.toList()..sort();
    final suggestions=ids.isEmpty?const AsyncData<List<DetailingAsset>>([]):ref.watch(plannedProductMaterialsProvider(jsonEncode(ids)));
    for(final asset in [...?suggestions.valueOrNull,...?assets.valueOrNull?.items]){_known[asset.id]=asset;}
    bool matches(DetailingAsset asset)=>[asset.title,asset.productName,asset.principalName,asset.type].whereType<String>().any((value)=>value.toLowerCase().contains(_query.toLowerCase()));
    final suggested=(suggestions.valueOrNull??const <DetailingAsset>[]).where(matches).toList()..sort((a,b)=>a.title.toLowerCase().compareTo(b.title.toLowerCase()));
    final suggestedIds=suggested.map((asset)=>asset.id).toSet();
    final others=(assets.valueOrNull?.items??const <DetailingAsset>[]).where((asset)=>!suggestedIds.contains(asset.id)).toList();
    Widget material(DetailingAsset asset)=>CheckboxListTile(
      value:_selected.contains(asset.id),
      onChanged:(value)=>setState(()=>value==true?_selected.add(asset.id):_selected.remove(asset.id)),
      title:Text(asset.title),
      subtitle:Text([asset.productName,asset.principalName,asset.type.toUpperCase()].whereType<String>().where((value)=>value.isNotEmpty).join(' · ')),
      secondary:Icon(Icons.slideshow_outlined,color:widget.suggestedProductIds.contains(asset.productId)?AppColors.brand500:scheme.onSurfaceVariant),
      controlAffinity:ListTileControlAffinity.trailing,
    );
    return SafeArea(child:Padding(padding:EdgeInsets.fromLTRB(AppSpacing.lg,AppSpacing.lg,AppSpacing.lg,AppSpacing.lg+sheetBottomInset(context)),child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      const Text('Plan e-detailing',style:AppTextStyles.headingLg),
      const SizedBox(height:AppSpacing.xs),
      Text('Materials for planned samples appear first. You can also choose any other active material. Nothing is selected automatically.',style:AppTextStyles.bodySm.copyWith(color:scheme.onSurfaceVariant)),
      const SizedBox(height:AppSpacing.md),
      TextField(decoration:const InputDecoration(prefixIcon:Icon(Icons.search_rounded),hintText:'Search title, product, principal or type'),onChanged:(value){
        _searchDelay?.cancel();_searchDelay=Timer(const Duration(milliseconds:300),(){if(mounted)setState((){_query=value.trim();_page=1;});});
      }),
      if(_selected.isNotEmpty) Padding(padding:const EdgeInsets.symmetric(vertical:8),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Text('${_selected.length} materials selected across all pages',style:AppTextStyles.bodySm),
        ConstrainedBox(constraints:const BoxConstraints(maxHeight:92),child:SingleChildScrollView(child:Wrap(spacing:6,children:[
          for(final id in _selected) InputChip(label:Text(_known[id]?.title??widget.initial.where((item)=>item.assetId==id).firstOrNull?.assetTitle??'Previously planned material'),onDeleted:()=>setState(()=>_selected.remove(id))),
        ]))),
      ])),
      Expanded(child:ListView(children:[
        if(ids.isNotEmpty)...[
          const Text('Suggested for planned samples',style:AppTextStyles.bodyMd),
          if(suggestions.isLoading) const LinearProgressIndicator(),
          if(suggestions.hasError) const Text('Suggestions are temporarily unavailable. You can still search all materials.'),
          if(!suggestions.isLoading && !suggestions.hasError && suggested.isEmpty) const Text('No matching materials for the selected sample products.'),
          ...suggested.map(material),
          const Divider(),
        ],
        const Text('All materials',style:AppTextStyles.bodyMd),
        if(assets.isLoading) const LinearProgressIndicator(),
        if(assets.hasError) const Text('Could not load materials. Please check your connection.'),
        ...others.map(material),
        if(!assets.isLoading && !assets.hasError && others.isEmpty && suggested.isEmpty) const Text('No active materials found.'),
        if(assets.valueOrNull!=null) Row(mainAxisAlignment:MainAxisAlignment.spaceBetween,children:[
          TextButton(onPressed:_page>1?()=>setState(()=>_page--):null,child:const Text('Previous')),
          Text('Page $_page of ${assets.valueOrNull!.totalPages}'),
          TextButton(onPressed:assets.valueOrNull!.hasMore?()=>setState(()=>_page++):null,child:const Text('More materials')),
        ]),
      ])),
      const SizedBox(height:AppSpacing.md),
      Row(children:[
        Expanded(child:OutlinedButton(onPressed:()=>Navigator.pop(context),child:const Text('Cancel'))),
        const SizedBox(width:AppSpacing.sm),
        Expanded(child:FilledButton(onPressed:()=>Navigator.pop(context,[for(final id in _selected)
          PlannedDetailingLine(targetType:widget.targetType,targetId:widget.targetId,assetId:id,
            assetTitle:_known[id]?.title??widget.initial.where((item)=>item.assetId==id).firstOrNull?.assetTitle,
            assetVersion:_known[id]?.version??widget.initial.where((item)=>item.assetId==id).firstOrNull?.assetVersion,
            productName:_known[id]?.productName??widget.initial.where((item)=>item.assetId==id).firstOrNull?.productName),
        ]),child:Text('Use ${_selected.length} materials'))),
      ]),
    ])));
  }
}
