import 'dart:math' as math;

import 'package:fl_chart/fl_chart.dart';
import 'package:flutter/material.dart';

import '../../core/theme/tokens.dart';
import 'pr_card.dart';

class ChartPoint {
  const ChartPoint({required this.label, required this.value});
  final String label;
  final double value;
}

class ChartSegment {
  const ChartSegment({required this.label, required this.value, required this.color});
  final String label;
  final double value;
  final Color color;
}

class ComparisonDatum {
  const ComparisonDatum({required this.label, required this.primary, required this.secondary});
  final String label;
  final double primary;
  final double secondary;
}

class ChartPanel extends StatelessWidget {
  const ChartPanel({
    required this.title,
    required this.child,
    this.subtitle,
    this.trailing,
    this.semanticSummary,
    this.footer,
    super.key,
  });

  final String title;
  final String? subtitle;
  final Widget child;
  final Widget? trailing;
  final String? semanticSummary;
  final Widget? footer;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return PrCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: AppTextStyles.headingMd.copyWith(color: theme.colorScheme.onSurface)),
                    if (subtitle != null) ...[
                      const SizedBox(height: 2),
                      Text(subtitle!, style: AppTextStyles.labelMd.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                    ],
                  ],
                ),
              ),
              if (trailing != null) trailing!,
            ],
          ),
          const SizedBox(height: AppSpacing.lg),
          Semantics(
            label: semanticSummary ?? title,
            image: true,
            child: ExcludeSemantics(child: child),
          ),
          if (semanticSummary != null) ...[
            const SizedBox(height: AppSpacing.md),
            Text(semanticSummary!, style: AppTextStyles.labelSm.copyWith(color: theme.colorScheme.onSurfaceVariant)),
          ],
          if (footer != null) ...[
            const SizedBox(height: AppSpacing.md),
            footer!,
          ],
        ],
      ),
    );
  }
}

class PremiumAreaChart extends StatelessWidget {
  const PremiumAreaChart({
    required this.points,
    this.color = AppColors.brand500,
    this.height,
    super.key,
  });

  final List<ChartPoint> points;
  final Color color;
  final double? height;

  @override
  Widget build(BuildContext context) {
    final resolvedHeight = height ?? (MediaQuery.sizeOf(context).width < 600 ? 210 : 260);
    if (points.isEmpty) {
      return SizedBox(height: resolvedHeight, child: const _ChartEmpty(message: 'No trend data available'));
    }
    if (points.length == 1) {
      return SizedBox(
        height: resolvedHeight,
        child: _SinglePoint(value: points.first.value, label: points.first.label, color: color),
      );
    }

    final theme = Theme.of(context);
    final values = points.map((point) => point.value.isFinite ? point.value : 0.0).toList();
    final maxValue = values.reduce(math.max);
    final minValue = values.reduce(math.min);
    final spread = math.max<double>(1.0, maxValue - minValue);
    final minY = minValue < 0 ? minValue - spread * 0.12 : 0.0;
    final maxY = maxValue > 0 ? maxValue + spread * 0.12 : (minValue < 0 ? 0.0 : 1.0);
    final axisRange = maxY - minY;
    final interval = axisRange <= 4 ? 1.0 : math.max<double>(1.0, (axisRange / 3).ceilToDouble());
    final textColor = theme.colorScheme.onSurfaceVariant;
    final reduced = AppMotion.reduced(context);

    return SizedBox(
      height: resolvedHeight,
      child: LineChart(
        LineChartData(
          minX: 0,
          maxX: (points.length - 1).toDouble(),
          minY: minY,
          maxY: maxY,
          borderData: FlBorderData(show: false),
          gridData: FlGridData(
            show: true,
            drawVerticalLine: false,
            horizontalInterval: interval,
            getDrawingHorizontalLine: (_) => FlLine(color: theme.dividerColor, strokeWidth: 1),
          ),
          titlesData: FlTitlesData(
            topTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
            rightTitles: const AxisTitles(sideTitles: SideTitles(showTitles: false)),
            leftTitles: AxisTitles(
              sideTitles: SideTitles(
                showTitles: true,
                reservedSize: 32,
                interval: interval,
                getTitlesWidget: (value, meta) => SideTitleWidget(
                  axisSide: meta.axisSide,
                  child: Text(value.round().toString(), style: AppTextStyles.labelSm.copyWith(color: textColor)),
                ),
              ),
            ),
            bottomTitles: AxisTitles(
              sideTitles: SideTitles(
                showTitles: true,
                reservedSize: 28,
                interval: 1,
                getTitlesWidget: (value, meta) {
                  final index = value.round();
                  if (index < 0 || index >= points.length || value != index) return const SizedBox.shrink();
                  return SideTitleWidget(
                    axisSide: meta.axisSide,
                    space: 8,
                    child: Text(points[index].label, style: AppTextStyles.labelSm.copyWith(color: textColor)),
                  );
                },
              ),
            ),
          ),
          lineTouchData: LineTouchData(
            touchTooltipData: LineTouchTooltipData(
              tooltipRoundedRadius: AppRadius.md,
              getTooltipColor: (_) => theme.colorScheme.inverseSurface,
              fitInsideHorizontally: true,
              fitInsideVertically: true,
              getTooltipItems: (spots) => spots.map((spot) {
                final index = spot.x.round().clamp(0, points.length - 1).toInt();
                return LineTooltipItem(
                  '${points[index].label}\n${spot.y.toStringAsFixed(spot.y % 1 == 0 ? 0 : 1)}',
                  AppTextStyles.labelMd.copyWith(color: theme.colorScheme.onInverseSurface, fontWeight: FontWeight.w600),
                );
              }).toList(),
            ),
          ),
          lineBarsData: [
            LineChartBarData(
              spots: [for (var i = 0; i < values.length; i++) FlSpot(i.toDouble(), values[i])],
              isCurved: true,
              curveSmoothness: 0.28,
              gradient: LinearGradient(
                begin: Alignment.centerLeft,
                end: Alignment.centerRight,
                colors: [color.withValues(alpha: 0.8), color],
              ),
              barWidth: 3,
              isStrokeCapRound: true,
              dotData: FlDotData(
                show: true,
                getDotPainter: (_, __, ___, ____) => FlDotCirclePainter(
                  radius: 3,
                  color: theme.colorScheme.surface,
                  strokeWidth: 2,
                  strokeColor: color,
                ),
              ),
              belowBarData: BarAreaData(
                show: true,
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [color.withValues(alpha: 0.28), color.withValues(alpha: 0.0)],
                ),
              ),
            ),
          ],
        ),
        duration: reduced ? Duration.zero : AppMotion.normal,
        curve: AppMotion.emphasized,
      ),
    );
  }
}

class PremiumDonutChart extends StatefulWidget {
  const PremiumDonutChart({
    required this.segments,
    this.centerLabel,
    this.centerValue,
    this.height,
    super.key,
  });

  final List<ChartSegment> segments;
  final String? centerLabel;
  final String? centerValue;
  final double? height;

  @override
  State<PremiumDonutChart> createState() => _PremiumDonutChartState();
}

class _PremiumDonutChartState extends State<PremiumDonutChart> {
  int _touchedIndex = -1;

  @override
  Widget build(BuildContext context) {
    final valid = widget.segments.where((segment) => segment.value.isFinite && segment.value > 0).toList();
    final resolvedHeight = widget.height ?? (MediaQuery.sizeOf(context).width < 600 ? 210.0 : 250.0);
    if (valid.isEmpty) return SizedBox(height: resolvedHeight, child: const _ChartEmpty(message: 'No distribution data available'));
    final total = valid.fold<double>(0, (sum, segment) => sum + segment.value);
    return SizedBox(
      height: resolvedHeight,
      child: Row(
        children: [
          Expanded(
            child: Stack(
              alignment: Alignment.center,
              children: [
                PieChart(
                  PieChartData(
                    centerSpaceRadius: 48,
                    sectionsSpace: 3,
                    pieTouchData: PieTouchData(
                      touchCallback: (event, response) {
                        if (!event.isInterestedForInteractions || response?.touchedSection == null) {
                          setState(() => _touchedIndex = -1);
                        } else {
                          setState(() => _touchedIndex = response!.touchedSection!.touchedSectionIndex);
                        }
                      },
                    ),
                    sections: [
                      for (var i = 0; i < valid.length; i++)
                        PieChartSectionData(
                          value: valid[i].value,
                          color: valid[i].color,
                          radius: i == _touchedIndex ? 28 : 22,
                          showTitle: false,
                        ),
                    ],
                  ),
                  duration: AppMotion.reduced(context) ? Duration.zero : AppMotion.normal,
                  curve: AppMotion.emphasized,
                ),
                Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(widget.centerValue ?? total.round().toString(), style: AppTextStyles.displayMd),
                    if (widget.centerLabel != null) Text(widget.centerLabel!, style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Flexible(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final segment in valid)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpacing.sm),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(width: 8, height: 8, decoration: BoxDecoration(color: segment.color, shape: BoxShape.circle)),
                        const SizedBox(width: AppSpacing.sm),
                        Flexible(child: Text('${segment.label}  ${segment.value.round()}', style: AppTextStyles.labelMd)),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class ExecutionComparisonChart extends StatelessWidget {
  const ExecutionComparisonChart({
    required this.rows,
    this.primaryLabel = 'Completed',
    this.secondaryLabel = 'Planned',
    this.onSelected,
    this.selectedIndex,
    super.key,
  });

  final List<ComparisonDatum> rows;
  final String primaryLabel;
  final String secondaryLabel;
  final ValueChanged<int>? onSelected;
  final int? selectedIndex;

  @override
  Widget build(BuildContext context) {
    if (rows.isEmpty) return const SizedBox(height: 210, child: _ChartEmpty(message: 'No team execution data available'));
    final maxValue = rows.expand((row) => [row.primary, row.secondary]).fold<double>(1, math.max);
    final visibleRows = rows.take(6).toList();
    return Column(
      children: [
        Row(
          children: [
            _LegendDot(color: AppColors.brand500, label: primaryLabel),
            const SizedBox(width: AppSpacing.lg),
            _LegendDot(color: AppColors.sales500, label: secondaryLabel),
          ],
        ),
        const SizedBox(height: AppSpacing.lg),
        for (var i = 0; i < visibleRows.length; i++)
          InkWell(
            onTap: onSelected == null ? null : () => onSelected!(i),
            borderRadius: BorderRadius.circular(AppRadius.md),
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: AppSpacing.sm, horizontal: AppSpacing.xs),
              decoration: BoxDecoration(
                color: selectedIndex == i ? AppColors.brand50 : Colors.transparent,
                borderRadius: BorderRadius.circular(AppRadius.md),
              ),
              child: Row(
                children: [
                  SizedBox(
                    width: 92,
                    child: Text(visibleRows[i].label, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppTextStyles.labelMd),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  Expanded(
                    child: Column(
                      children: [
                        _HorizontalBar(value: visibleRows[i].secondary, maxValue: maxValue, color: AppColors.sales500.withValues(alpha: 0.35)),
                        const SizedBox(height: 4),
                        _HorizontalBar(value: visibleRows[i].primary, maxValue: maxValue, color: AppColors.brand500),
                      ],
                    ),
                  ),
                  const SizedBox(width: AppSpacing.sm),
                  SizedBox(width: 42, child: Text('${visibleRows[i].primary.round()}/${visibleRows[i].secondary.round()}', textAlign: TextAlign.end, style: AppTextStyles.labelSm)),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

class _HorizontalBar extends StatelessWidget {
  const _HorizontalBar({required this.value, required this.maxValue, required this.color});
  final double value;
  final double maxValue;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) => Align(
        alignment: Alignment.centerLeft,
        child: AnimatedContainer(
          duration: AppMotion.reduced(context) ? Duration.zero : AppMotion.normal,
          curve: AppMotion.emphasized,
          height: 6,
          width: constraints.maxWidth * (value / maxValue).clamp(0, 1),
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.centerLeft,
              end: Alignment.centerRight,
              colors: [color, Color.alphaBlend(Colors.white.withValues(alpha: 0.22), color)],
            ),
            borderRadius: BorderRadius.circular(AppRadius.full),
          ),
        ),
      ),
    );
  }
}

class _LegendDot extends StatelessWidget {
  const _LegendDot({required this.color, required this.label});
  final Color color;
  final String label;

  @override
  Widget build(BuildContext context) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(width: 8, height: 8, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 6),
          Text(label, style: AppTextStyles.labelSm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        ],
      );
}

class _SinglePoint extends StatelessWidget {
  const _SinglePoint({required this.value, required this.label, required this.color});
  final double value;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(width: 14, height: 14, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
            const SizedBox(height: AppSpacing.sm),
            Text(value.toStringAsFixed(value % 1 == 0 ? 0 : 1), style: AppTextStyles.displayMd),
            Text(label, style: AppTextStyles.labelMd.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          ],
        ),
      );
}

class _ChartEmpty extends StatelessWidget {
  const _ChartEmpty({required this.message});
  final String message;

  @override
  Widget build(BuildContext context) => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.insert_chart_outlined_rounded, color: Theme.of(context).colorScheme.onSurfaceVariant),
            const SizedBox(height: AppSpacing.sm),
            Text(message, style: AppTextStyles.bodySm.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          ],
        ),
      );
}
